'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { GrokAcp, executable } = require('./grok-acp.cjs');

function createGrokDispatch({
  appRoot, dataRoot, nodeExecutable,
  createClient = options => new GrokAcp(options),
  getExecutable = executable,
  maxConcurrent = 3,
}) {
  if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > 4)
    throw Object.assign(Error('Grok 后台会话并发上限需要为 1–4'), { code: 'INVALID_ARGUMENT', notSent: true });
  const jobs = new Map(), pending = [], active = new Set();
  let closed = false, pumping = false;
  const current = job => !closed && !job.cancelled && jobs.get(job.handoffId) === job;
  const cancelledError = () => Object.assign(Error('Grok 任务已取消'), { code: 'GROK_CANCELLED' });
  const forget = job => { if (jobs.get(job.handoffId) === job) jobs.delete(job.handoffId); };
  function interrupt(job, error) {
    if (job.interruption) return;
    job.interruption = error;
    job.interrupt(error);
  }
  function closeClient(job) {
    if (!job.client || job.clientClosed) return;
    job.clientClosed = true;
    try { job.client.close(); } catch { /* Cancellation still retires this dispatch. */ }
  }
  function check(job) {
    if (job.interruption) throw job.interruption;
    if (!current(job)) throw cancelledError();
  }
  async function step(job, operation) {
    check(job);
    // Closing ACP normally rejects its requests. This interruption also stops
    // initialization/network waits and clients whose close has not settled yet.
    const result = await Promise.race([
      Promise.resolve().then(() => { check(job); return operation(); }),
      job.interrupted.then(error => { throw error; }),
    ]);
    check(job);
    return result;
  }
  function update(job, event) {
    if (!current(job)) return;
    try { job.onUpdate(event); }
    catch (error) { interrupt(job, error); }
  }
  function finish(job, result) {
    if (!current(job) || job.finished) return;
    job.finished = true;
    // A callback may immediately dispatch the same handoff again. Cleanup below
    // must compare job identity rather than delete by the reused handoff ID.
    forget(job);
    try { job.onFinish(result); } catch { /* A reporting callback cannot replay or block another job. */ }
  }
  function status() {
    const file = getExecutable();
    return {
      installed: !!file, executable: file, mode: 'local-acp', running: jobs.size,
      active: active.size, queued: pending.filter(current).length,
      stopping: [...active].filter(job => job.cancelled).length, maxConcurrent,
    };
  }
  async function run(job) {
    let client, text = '', sessionId = null, lastTool = '', messageTimer = null, lastMessage = '';
    const listeners = [];
    const flushMessage = () => {
      if (messageTimer) { clearTimeout(messageTimer); messageTimer = null; }
      if (text !== lastMessage && current(job)) {
        lastMessage = text;
        update(job, { status: 'grok_running', message: text, recordHistory: false });
      }
    };
    try {
      check(job);
      update(job, { status: 'grok_running', text: 'Grok Build 正在建立后台会话' });
      check(job);
      client = createClient({ cwd: job.folder });
      job.client = client;
      const listen = (event, handler) => { client.on(event, handler); listeners.push([event, handler]); };
      listen('failure', error => { if (current(job)) interrupt(job, error || Error('Grok Build 会话未完成')); });
      listen('notification', message => {
        if (!current(job) || message.method !== 'session/update' || !sessionId) return;
        if (message.params?.sessionId && message.params.sessionId !== sessionId) return;
        const item = message.params?.update;
        if (item?.sessionUpdate === 'agent_message_chunk' && item.content?.type === 'text') {
          text = (text + item.content.text).slice(-6000);
          if (!messageTimer) messageTimer = setTimeout(flushMessage, 1000);
        }
        if (item?.sessionUpdate === 'tool_call' && lastTool !== item.toolCallId) {
          lastTool = item.toolCallId;
          update(job, { status: 'grok_running', text: '工具调用：' + String(item.title || item.kind || '浏览器操作').slice(0, 120) });
        }
        if (item?.sessionUpdate === 'tool_call_update' && ['completed', 'failed'].includes(item.status))
          update(job, { status: 'grok_running', text: (item.status === 'completed' ? '工具执行已返回' : '工具执行遇到问题') + (item.title ? '：' + String(item.title).slice(0, 120) : '') });
      });
      listen('permission', event => { if (current(job) && !event.allowed) update(job, { status: 'grok_running', text: '已拒绝任务范围外的工具请求' }); });
      update(job, { status: 'grok_running', text: '正在检查 Grok 网络连接' });
      await step(job, () => client.checkNetwork?.());
      update(job, { status: 'grok_running', text: '正在初始化 Grok 并核对本机登录' });
      await step(job, () => client.initialize());
      await step(job, () => client.authenticate());
      const session = await step(job, () => client.request('session/new', {
        cwd: job.folder,
        mcpServers: [{
          name: 'satloot_task', command: nodeExecutable,
          args: [path.join(appRoot, 'scripts', 'task-mcp-server.cjs')],
          env: [{ name: 'ELECTRON_RUN_AS_NODE', value: '1' }, { name: 'SATLOOT_HANDOFF_ID', value: job.handoffId }],
        }],
      }));
      sessionId = session.sessionId;
      if (typeof sessionId !== 'string' || !sessionId) throw Error('Grok 没有返回有效会话编号');
      job.sessionId = sessionId;
      update(job, { status: 'grok_running', text: 'Grok 后台会话已建立', sessionId });
      const prompt = '处理 SATLOOT 交接任务 handoffId=' + job.handoffId + '。首先调用 satloot_task 的 workspace_task 读取任务、executionRules、previousExecution 和工具参数说明。仅使用此服务器的三个工具，不能使用文件、终端、其他浏览器或其他 MCP 服务。浏览器只用 workspace_task_browser 并填写相同 handoffId；其中 arguments 不传 profileId/projectId。读取页面、按验收条件执行、核对真实结果。阶段进度与结果调用 workspace_task_report；结束先经 workspace_task_browser release，再报告 review / needs_user / failed。不要把已点击或已发送当成完成。';
      const result = await step(job, () => client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: prompt }] }, 30 * 60 * 1000));
      flushMessage();
      check(job);
      finish(job, { sessionId, text, stopReason: result.stopReason || 'unknown', cancelled: false });
    } catch (error) {
      flushMessage();
      if (!job.cancelled) finish(job, { sessionId, error: String(error.message || 'Grok 运行未完成').slice(0, 600), text });
    } finally {
      if (messageTimer) clearTimeout(messageTimer);
      for (const [event, handler] of listeners) client.off?.(event, handler);
      closeClient(job);
      forget(job);
      active.delete(job);
      pump();
    }
  }
  function pump() {
    if (closed || pumping) return;
    pumping = true;
    try {
      while (active.size < maxConcurrent && pending.length) {
        const job = pending.shift();
        if (!current(job)) continue;
        job.state = 'running';
        active.add(job);
        job.run = Promise.resolve().then(() => run(job));
        job.run.catch(() => {});
      }
    } finally { pumping = false; }
  }
  function dispatch({ handoffId, profileId, onUpdate = () => {}, onFinish = () => {} }) {
    if (closed) throw Object.assign(Error('Grok 派发器已关闭'), { code: 'GROK_DISPATCH_CLOSED', notSent: true });
    if (typeof handoffId !== 'string' || !/^[\w-]{1,100}$/.test(handoffId))
      throw Object.assign(Error('Grok 交接任务编号不正确'), { code: 'INVALID_ARGUMENT', notSent: true });
    const existing = jobs.get(handoffId);
    if (existing) return { messageId: existing.id, accepted: true, queued: existing.state === 'queued' };
    if (!getExecutable()) throw Object.assign(Error('没有找到本机 Grok Build，请先安装并登录'), { notSent: true });
    const folder = path.join(dataRoot, 'grok-tasks', handoffId);
    fs.mkdirSync(folder, { recursive: true });
    const job = { id: crypto.randomUUID(), handoffId, profileId, folder, onUpdate, onFinish, state: 'queued', cancelled: false, client: null };
    job.interrupted = new Promise(resolve => { job.interrupt = resolve; });
    jobs.set(handoffId, job);
    pending.push(job);
    pump();
    const queued = job.state === 'queued';
    if (queued) {
      try { onUpdate({ status: 'grok_queued', text: `Grok 后台会话已满（最多 ${maxConcurrent} 个），任务按接收顺序等待` }); }
      catch (error) { cancel(handoffId); throw Object.assign(error, { notSent: true }); }
    }
    return { messageId: job.id, accepted: true, queued };
  }
  async function cancel(handoffId) {
    const job = jobs.get(handoffId);
    if (!job) return { ok: true, running: false, cancelled: false };
    job.cancelled = true;
    forget(job);
    const index = pending.indexOf(job);
    if (index >= 0) pending.splice(index, 1);
    interrupt(job, cancelledError());
    if (job.sessionId) try { job.client?.write({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: job.sessionId } }); } catch {}
    closeClient(job);
    pump();
    return { ok: true, running: false, cancelled: true, queued: job.state === 'queued' };
  }
  return {
    status, dispatch, cancel,
    async close() {
      closed = true;
      for (const id of [...jobs.keys()]) cancel(id);
      pending.length = 0;
      await Promise.allSettled([...active].map(job => job.run));
    },
  };
}
module.exports = { createGrokDispatch };
