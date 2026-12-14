const net = require('node:net'), fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const {controlScope} = require('./agent-owner.cjs');
const {createRequestContext} = require('./request-context.cjs');
const {errorResult} = require('./error-protocol.cjs');
const LIMIT = 64000, REQUEST_PROTOCOL = 1;
const endpointFile = (root, scope = 'workspace') => path.join(root,
  controlScope(scope) === 'owner' ? '.owner-control-endpoint.json' : '.control-endpoint.json');
function equal(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}
async function listen({root, handle, scope = 'workspace',lifetimes}) {
  scope = controlScope(scope);
  const token = crypto.randomBytes(32).toString('hex');
  const pipe = process.platform === 'win32'
    ? '\\\\.\\pipe\\satloot-' + crypto.randomBytes(20).toString('hex')
    : path.join(root, '.control-' + crypto.randomUUID() + '.sock');
  const connections = new Set();
  const server = net.createServer(socket => {
    const connection = {socket, requestContext:null};
    connections.add(connection);
    let text = '', done = false, responded = false;
    const cancel = () => {
      if(connection.lifetime){lifetimes.close(connection.lifetime);return;}
      if (!responded) connection.requestContext?.cancel('transport-disconnected');
    };
    const respond = result => {
      if (responded || socket.destroyed || !socket.writable) return;
      responded = true;
      socket.end(JSON.stringify(result) + '\n');
    };
    socket.setTimeout(205000, () => {cancel();socket.destroy();});
    socket.on('error', cancel);
    socket.on('end', cancel);
    socket.on('close', () => {cancel();connections.delete(connection);});
    socket.on('data', chunk => {
      if (done) return;
      text += chunk;
      if (Buffer.byteLength(text) > LIMIT) {done = true;socket.destroy();return;}
      const newline = text.indexOf('\n');
      if (newline < 0) return;
      done = true;
      (async () => {
        let authenticated = false, context, unsubscribe = () => {};
        try {
          const request = JSON.parse(text.slice(0, newline));
          if (!equal(request.token, token)) throw Error('Unauthorized');
          authenticated = true;
          if(request.kind==='owner-lifetime'){
            if(!lifetimes)throw Object.assign(Error('管理器尚未支持连接寿命保护'),{code:'OWNER_LIFETIME_UNAVAILABLE'});
            const session=lifetimes.open(scope);connection.lifetime=session;socket.setTimeout(0);
            responded=true;socket.write(JSON.stringify(lifetimes.ack(session))+'\n');return;
          }
          const ownerSession=request.ownerSession?lifetimes?.authenticate(request.ownerSession,scope):null;
          if(request.ownerSession&&!ownerSession)throw Object.assign(Error('工具连接已失效，请恢复同一任务并重新读取'),{code:'OWNER_CONNECTION_CLOSED'});
          const timeout = request.job?.action === 'run' ? 190000 : 65000;
          const created = Date.parse(request.job?.createdAt);
          context = createRequestContext({
            requestId:request.requestId ?? request.job?.requestId ?? request.job?.id,
            deadlineAt:request.deadlineAt ?? request.job?.deadlineAt ?? (Number.isFinite(created)?created+timeout:undefined),
            timeout,
          });
          connection.requestContext = context;
          unsubscribe = context.onCancel(error => respond(errorResult(error, context)));
          if (socket.destroyed || socket.readableEnded) context.cancel('transport-disconnected');
          context.throwIfCancelled('rpc-host-admission');
          const result = await (lifetimes?lifetimes.track(ownerSession,context,()=>handle(request.job,{scope,requestContext:context,ownerSession})):handle(request.job, {scope, requestContext:context}));
          context.throwIfCancelled('rpc-host-complete');
          respond(result);
        } catch (error) {
          respond(authenticated ? errorResult(error, context) : {
            ok:false, code:'CONNECTION_FAILED', error:'本机请求未能验证或处理',
          });
        } finally {
          // A cancelled response never races the handler out of its lifecycle
          // lease. Its real promise remains observed until it finishes.
          unsubscribe();context?.dispose();
        }
      })().catch(() => {cancel();socket.destroy();});
    });
  });
  await new Promise((resolve, reject) => {server.once('error', reject);server.listen(pipe, resolve);});
  const file = endpointFile(root, scope);
  fs.writeFileSync(file, JSON.stringify({version:1,requestProtocol:REQUEST_PROTOCOL,...(lifetimes?{ownerLifetimeProtocol:1}:{}),scope,pipe,token,pid:process.pid}), {mode:0o600});
  return {
    close() {
      try {if (JSON.parse(fs.readFileSync(file)).token === token) fs.unlinkSync(file);} catch {}
      for (const {socket,requestContext,lifetime} of connections) {if(lifetime)lifetimes.close(lifetime);requestContext?.cancel('transport-closed');socket.destroy();}
      server.close();
    },
  };
}
function request(root, job, {timeout = 60000, scope = 'workspace', requestId, deadlineAt, signal,ownerSession} = {}) {
  scope = controlScope(scope);
  return new Promise((resolve, reject) => {
    const start = performance.now();
    let context, endpoint;
    try {
      context = createRequestContext({requestId:requestId ?? job?.requestId ?? job?.id,
        deadlineAt:Math.min(deadlineAt ?? job?.deadlineAt ?? Infinity, Date.now() + timeout),timeout,signal});
      context.throwIfCancelled('rpc-before-connect');
      try {
        endpoint = JSON.parse(fs.readFileSync(endpointFile(root, scope), 'utf8'));
        if (endpoint.version !== 1 || (endpoint.scope || 'workspace') !== scope ||
            typeof endpoint.token !== 'string' || !/^[a-f\d]{64}$/.test(endpoint.token) ||
            (process.platform === 'win32' && !/^\\\\\.\\pipe\\satloot-[a-f\d]{40}$/.test(endpoint.pipe))) throw Error();
      } catch {throw Object.assign(Error('本机连接器未运行'), {code:'CONNECTION_FAILED',beforeSend:true});}
      if (endpoint.requestProtocol !== REQUEST_PROTOCOL)
        throw Object.assign(Error('本机管理器尚未支持请求取消，请完成 SATLOOT 更新后再执行'), {code:'CONTROL_PROTOCOL_MISMATCH',beforeSend:true});
    } catch (error) {context?.dispose();reject(error);return;}
    let socket, text = '', sent = false, settled = false, unsubscribe = () => {};
    function finish(error, result) {
      if (settled) return;
      settled = true;unsubscribe();context.dispose();
      if (error) {socket?.destroy();reject(error);} else {socket?.end();resolve(result);}
    }
    function transportFailure(message) {
      if (settled) return;
      unsubscribe();context.cancel('transport-disconnected');
      const state = context.snapshot();
      finish(Object.assign(Error(message), {code:'CONNECTION_FAILED',beforeSend:!sent,
        requestId:context.requestId,deadlineAt:context.deadlineAt,
        details:{...state,outcome:sent?'unknown':'not-dispatched',retryable:false}}));
    }
    unsubscribe = context.onCancel(error => finish(error));
    if (settled) return;
    try {socket = net.createConnection(endpoint.pipe);} catch {transportFailure('本机连接器未运行');return;}
    socket.on('connect', () => {
      if (settled) return;
      try {
        context.throwIfCancelled('rpc-before-send');
        const body = JSON.stringify({token:endpoint.token,job,...context.metadata(),...(ownerSession?{ownerSession}:{})}) + '\n';
        if (Buffer.byteLength(body) > LIMIT) throw Object.assign(Error('本机请求过大'), {code:'INVALID_ARGUMENT',beforeSend:true});
        // Once handed to the socket, assume the host may have received it.
        // A disconnect/timeout is never an instruction to replay the action.
        context.markDispatched('rpc-transport-write');sent = true;socket.write(body);
      } catch (error) {finish(error);}
    });
    socket.on('data', chunk => {
      if (settled) return;
      text += chunk;
      if (Buffer.byteLength(text) > 1024 * 1024) {transportFailure('控制接口返回超出限制');return;}
      const newline = text.indexOf('\n');
      if (newline < 0) return;
      try {
        const result = JSON.parse(text.slice(0, newline));
        if (!result || typeof result !== 'object' || Array.isArray(result)) throw Error();
        const totalMs = Math.round(performance.now() - start);
        result.timing = {...result.timing,controlMs:totalMs,transportAndHostMs:Math.max(0,totalMs-(result.timing?.totalMs||0))};
        finish(null, result);
      } catch {transportFailure('控制接口返回无效结果');}
    });
    socket.on('error', () => transportFailure('本机控制通道断开'));
    socket.on('close', () => transportFailure('本机控制通道已关闭，结果需要核对'));
  });
}
module.exports = {listen, request, endpointFile, REQUEST_PROTOCOL};
