const path = require('node:path');
const readline = require('node:readline');
const crypto = require('node:crypto');
const {AsyncLocalStorage} = require('node:async_hooks');
const {pathToFileURL} = require('node:url');

const instructions = require('../app/execution-rules.cjs').instructions();

// The real transport is injectable for tests; production constructs only local bridges.
function createMcpServer({input, output, bridge, taskBridge, schemas, workspaceTaskTools,
  activity = {initialized() {}, called() {}, close() {}}, closeLifetime,version, owner = 'mcp-' + crypto.randomUUID()}) {
  const scope = new AsyncLocalStorage();
  const inflight = new Map();
  let initialized = false, closing = false, closePromise;
  const send = value => output.write(JSON.stringify(value) + '\n');
  const cancelled = () => Object.assign(Error('本次请求已取消；已经发送的动作可能已执行，请重新读取实际状态。'), {code:'REQUEST_CANCELLED'});
  // Guard nested workspace calls as well, without changing task ownership.
  // A single cancellation never kills the browser or releases another page.
  for (const client of [bridge, taskBridge]) {
    const invoke = client.invoke;
    if (typeof invoke !== 'function') continue;
    client.invoke = async (...args) => {
      const current = scope.getStore();
      if (current?.cancelled) throw cancelled();
      if (current) current.dispatched = true;
      const value = await invoke.apply(client, args);
      if (current?.cancelled) throw cancelled();
      return value;
    };
  }
  const reply = (record, payload) => {
    if (record.responded || closing) return;
    record.responded = true;
    send({jsonrpc:'2.0', id:record.id, ...payload});
  };
  const toolResult = value => ({...(value?.ok === false ? {isError:true} : {}), content:[{type:'text', text:JSON.stringify(value)}]});
  async function dispatch(msg, record) {
    if (msg.method === 'initialize') {
      if (initialized) return reply(record, {error:{code:-32600, message:'MCP session is already initialized'}});
      initialized = true;
      activity.initialized(msg.params?.clientInfo);
      return reply(record, {result:{protocolVersion:'2024-11-05', capabilities:{tools:{listChanged:false}}, serverInfo:{name:'satloot-browser', version}, instructions}});
    }
    if (msg.method === 'ping') return reply(record, {result:{}});
    if (!initialized) return reply(record, {error:{code:-32002, message:'Initialize the MCP session before calling tools'}});
    if (msg.method === 'tools/list') return reply(record, {result:{tools:[...schemas.map(t => ({
      name:t.name, description:t.description,
      inputSchema:{...t.inputSchema, properties:{projectId:{type:'string', description:'本机个人使用留空，直接指定环境；工作台交接使用 workspace_task_browser'}, ...t.inputSchema.properties}, required:['projectId', ...t.inputSchema.required]},
      annotations:{readOnlyHint:['list_profiles','tabs','tasks','inspect','read_page','files','downloads','metrics'].includes(t.name), destructiveHint:!['list_profiles','tabs','tasks','inspect','read_page','files','downloads','metrics','release','open_profile'].includes(t.name), openWorldHint:true},
    })), ...workspaceTaskTools]}});
    if (msg.method !== 'tools/call') return reply(record, {error:{code:-32601, message:'Unsupported MCP method'}});
    let result;
    try {
      if (!msg.params || typeof msg.params.name !== 'string') throw Error('浏览器工具请求参数不正确');
      const {projectId, ...args} = msg.params.arguments || {};
      let value;
      if (workspaceTaskTools.some(t => t.name === msg.params.name)) {
        value = await taskBridge.handle(msg.params.name, msg.params.arguments || {}, owner);
      } else if (msg.params.name === 'list_profiles' && !projectId) {
        value = await bridge.invoke(['list','--owner'], undefined, {tool:'list_profiles', callId:crypto.randomUUID(), projectId:''});
      } else {
        record.run = {id:owner, projectId, mode:'workspaceWrite', requestId:record.id};
        value = await bridge.handle({namespace:'satloot_browser', tool:msg.params.name, arguments:args}, record.run);
      }
      result = toolResult(value);
    } catch (error) {
      result = {isError:true, content:[{type:'text', text:error.message}]};
    }
    if (!record.cancelled) {
      activity.called(!result.isError);
      reply(record, {result});
    }
  }
  const reader = readline.createInterface({input, crlfDelay:Infinity});
  reader.on('line', line => {
    if (closing) return;
    if (Buffer.byteLength(line) > 65536) return send({jsonrpc:'2.0', id:null, error:{code:-32600, message:'MCP request is too large'}});
    let msg;
    try { msg = JSON.parse(line); }
    catch { return send({jsonrpc:'2.0', id:null, error:{code:-32700, message:'Invalid JSON'}}); }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string')
      return send({jsonrpc:'2.0', id:null, error:{code:-32600, message:'Invalid MCP request'}});
    if (!Object.hasOwn(msg, 'id')) {
      if (msg.method === 'notifications/cancelled') {
        const record = inflight.get(msg.params?.requestId);
        if (record && record.method === 'tools/call' && !record.responded) {
          record.cancelled = true;
          if (record.run) record.run.interrupted = true;
          // The backend may have sent the action already. Keep its transport
          // alive until settled; EOF cleanup releases only this connection.
          reply(record, {result:toolResult({ok:false, code:'REQUEST_CANCELLED', error:cancelled().message, actionMayHaveRun:record.dispatched})});
        }
      }
      return;
    }
    if (!['string','number'].includes(typeof msg.id) || (typeof msg.id === 'number' && !Number.isFinite(msg.id)))
      return send({jsonrpc:'2.0', id:null, error:{code:-32600, message:'Invalid request id'}});
    if (inflight.has(msg.id)) return send({jsonrpc:'2.0', id:msg.id, error:{code:-32600, message:'Request id is already in flight'}});
    const record = {id:msg.id, method:msg.method, cancelled:false, dispatched:false, responded:false, promise:null};
    inflight.set(record.id, record);
    record.promise = scope.run(record, () => dispatch(msg, record)).catch(() => {
      if (!record.cancelled) reply(record, {error:{code:-32603, message:'Local browser request failed'}});
    }).finally(() => inflight.delete(record.id));
  });
  function close() {
    if (closePromise) return closePromise;
    closing = true;
    for (const record of inflight.values()) {
      record.cancelled = true;
      if (record.run) record.run.interrupted = true;
    }
    // Cancel this connection's recipe waits before draining them. Waiting for
    // run_recipe first can deadlock behind the same connection's wallet task.
    const pending=[...inflight.values()].map(record=>record.promise);
    closePromise = Promise.allSettled(closeLifetime?[closeLifetime()]:[bridge.cancelPending?.(owner), taskBridge.cancelPending?.(owner)])
      .then(() => Promise.allSettled(pending))
      .then(() => closeLifetime?undefined:Promise.allSettled([bridge.disconnect ? bridge.disconnect(owner) : bridge.cancel(owner), taskBridge.disconnect ? taskBridge.disconnect(owner) : taskBridge.cancel(owner)]))
      .finally(() => activity.close());
    return closePromise;
  }
  reader.on('close', close);
  return {close, reader, inflight};
}

async function main() {
  const {BrowserTools, browserTools} = await import(pathToFileURL(path.resolve(__dirname, '../app/agent-tools.mjs')));
  const {WorkspaceTaskTools, workspaceTaskTools} = await import(pathToFileURL(path.resolve(__dirname, '../app/workspace-task-tools.mjs')));
  const connection = require('../app/codex-connection.cjs');
  const bootstrap=new BrowserTools(path.join(__dirname,'browserctl.cjs'));
  const lifetime=require('../app/agent-owner.cjs').createOwnerLifetimeClient({root:connection.dataRoot(),prepare:scope=>bootstrap.invoke(['connection-ready',...(scope==='owner'?['--owner']:[])])});
  const bridge = new BrowserTools(path.join(__dirname, 'browserctl.cjs'), {localOwner:true,lifetime});
  const taskBridge = new WorkspaceTaskTools(path.join(__dirname, 'browserctl.cjs'),{lifetime});
  const explicitClient=process.argv.find(arg=>/^--client=(codex|workbuddy)$/.test(arg))?.slice('--client='.length);
  const activity = connection.session(connection.dataRoot(),explicitClient||'auto');
  process.once('exit', () => activity.close());
  const server = createMcpServer({input:process.stdin, output:process.stdout, bridge, taskBridge, schemas:browserTools[0].tools, workspaceTaskTools, activity,closeLifetime:()=>lifetime.close(),version:require('../package.json').version});
  server.reader.on('close', () => server.close().finally(() => process.exit()));
}

module.exports = {createMcpServer,main};
if (require.main === module) main().catch(() => {process.stderr.write('SATLOOT browser tools failed to start\n'); process.exitCode = 1;});
