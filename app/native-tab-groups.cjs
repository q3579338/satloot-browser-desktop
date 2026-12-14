'use strict';
const path = require('node:path');
const EXTENSION_ID = 'hhppekclhgfpjcjgfkmmakpmjedinjij';
const CONTROL_URL = `chrome-extension://${EXTENSION_ID}/control.html`;
const colors = ['blue','purple','green','cyan','orange','pink','yellow','red'];
const finished = new Set(['released','done','completed','cancelled','canceled','failed','error','expired','suspended']);
function taskGroupLabel(task) {
  const project = String(task.projectName || ({quip:'QUIP',genlayer:'GEN',claude:'Claude'}[task.projectId]) || '').trim();
  const name = String(task.name || '').trim();
  const generic = /^(?:(?:Codex|Grok(?: Build)?|WorkBuddy|AI)\s*(?:当前)?任务|浏览器任务)$/i.test(name);
  const title = (project ? (!name || generic || name.toLowerCase() === project.toLowerCase() ? project : `${project} · ${name}`) : name || 'AI 任务').slice(0, 64);
  let hash = 0; for (const c of String(task.id)) hash = (Math.imul(hash,31) + c.charCodeAt(0)) | 0;
  return {title, color:colors[(hash >>> 0) % colors.length]};
}
function groupablePage(page) {
  return page && !page.isClosed() && /^(https?:|about:blank(?:$|[?#])|chrome:\/\/newtab(?:\/|$)|file:)/.test(page.url());
}
async function openBridge(context) {
  const client = await context.browser().newBrowserCDPSession();
  let targetId, sessionId, sequence = 0;
  const pending = new Map();
  const receive = event => {
    if (event.sessionId !== sessionId) return;
    let reply; try { reply = JSON.parse(event.message); } catch { return; }
    const item = pending.get(reply.id); if (!item) return;
    pending.delete(reply.id); clearTimeout(item.timer);
    reply.error ? item.reject(Error(reply.error.message)) : item.resolve(reply.result);
  };
  client.on('Target.receivedMessageFromTarget', receive);
  const send = (method, params) => new Promise((resolve, reject) => {
    const id = ++sequence, timer = setTimeout(() => { pending.delete(id); reject(Error('Chrome 标签分组响应超时')); }, 8000);
    pending.set(id, {resolve, reject, timer});
    client.send('Target.sendMessageToTarget', {sessionId, message:JSON.stringify({id, method, params})}).catch(error => {clearTimeout(timer); pending.delete(id); reject(error);});
  });
  async function close() {
    for (const item of pending.values()) {clearTimeout(item.timer); item.reject(Error('标签分组连接已结束'));}
    pending.clear();
    if (targetId) await client.send('Target.closeTarget', {targetId}).catch(() => {});
    client.off('Target.receivedMessageFromTarget', receive);
    await client.detach().catch(() => {});
  }
  try {
    // Session-only program component. No persistent installation, profile
    // preference rewrite, management toggle or wallet-extension change.
    const loaded = await client.send('Extensions.loadUnpacked', {path:path.join(__dirname,'native-tab-groups')});
    if (loaded.id !== EXTENSION_ID) throw Error('标签分组组件身份不符');
    ({targetId} = await client.send('Target.createTarget', {url:CONTROL_URL, background:true, hidden:true}));
    ({sessionId} = await client.send('Target.attachToTarget', {targetId, flatten:false}));
    const deadline = Date.now() + 8000;
    for (;;) {
      const value = await send('Runtime.evaluate', {expression:`location.href===${JSON.stringify(CONTROL_URL)}&&typeof globalThis.satlootSyncTabGroups==='function'`, returnByValue:true});
      if (value.result?.value === true) break;
      if (Date.now() >= deadline) throw Error('Chrome 标签分组组件未就绪');
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    return {close, async sync(groups) {
      const expression = `(()=>{if(location.href!==${JSON.stringify(CONTROL_URL)})throw Error('Invalid grouping target');return globalThis.satlootSyncTabGroups(${JSON.stringify(groups)})})()`;
      const reply = await send('Runtime.evaluate', {expression, awaitPromise:true, returnByValue:true});
      if (reply.exceptionDetails || reply.result?.value?.ok !== true) throw Error('Chrome 未完成标签分组');
      return reply.result.value;
    }};
  } catch (error) {await close(); throw error;}
}
function createNativeTabGroups({context, view, getTasks, onNotice=()=>{}, bridgeFactory=openBridge}) {
  let closed = false, timer = null, inFlight = null, dirty = false, bridge = null, lastKey = '', lastResult = null, failed = false;
  const targets = new WeakMap(), bound = new Map();
  async function targetOf(page) {
    if (!targets.has(page)) targets.set(page, (async () => {
      const session = await context.newCDPSession(page);
      try { return (await session.send('Target.getTargetInfo')).targetInfo.targetId; }
      finally { await session.detach().catch(() => {}); }
    })().catch(error => {targets.delete(page); throw error;}));
    return targets.get(page);
  }
  async function sync() {
    const entries = [];
    for (const task of getTasks()) {
      if (!task.id || finished.has(task.status)) continue;
      const pages = [...new Set([...(task.pageIds || []),task.pageId].filter(Boolean))].map(id=>view.getPage(id)).filter(groupablePage);
      const ids = (await Promise.all(pages.map(p=>targetOf(p).catch(()=>null)))).filter(Boolean);
      if (ids.length) entries.push({taskId:task.id, ...taskGroupLabel(task), targets:ids.sort()});
    }
    const key = JSON.stringify(entries);
    if (closed || !entries.length || key === lastKey || failed) return lastResult;
    bridge ||= await bridgeFactory(context);
    if (closed) return;
    lastResult = await bridge.sync(entries); lastKey = key;
    return lastResult;
  }
  async function flush() {
    if (timer) {clearTimeout(timer); timer = null;}
    dirty = true;
    if (inFlight) return inFlight;
    inFlight = (async () => {
      while (dirty && !closed && !failed) {
        dirty = false;
        try {await sync();} catch {
          failed = true;
          onNotice('Chrome 标签分组暂未连接，网页和任务仍保留；重新打开此环境后可重试。');
        }
      }
      return lastResult;
    })();
    try {return await inFlight;} finally {inFlight = null;}
  }
  function request() {
    if (closed || failed) return;
    dirty = true;
    if (!timer && !inFlight) {timer=setTimeout(()=>{timer=null;void flush();},150); timer.unref?.();}
  }
  function added(page) {
    if (closed || bound.has(page) || page.url().startsWith(`chrome-extension://${EXTENSION_ID}/`)) return;
    const navigation=frame=>{if(frame===page.mainFrame())request();};
    const ended=()=>{page.off('framenavigated',navigation);page.off('close',ended);bound.delete(page);request();};
    page.on('framenavigated',navigation);page.on('close',ended);bound.set(page,ended);request();
  }
  for (const page of context.pages()) added(page);
  context.on('page',added);
  return {request,flush,state:()=>({connected:!!bridge&&!failed,failed,lastResult}),async close(){
    closed=true;if(timer)clearTimeout(timer);context.off('page',added);
    for(const ended of [...bound.values()])ended();
    await inFlight?.catch(()=>{});await bridge?.close();
  }};
}
module.exports={createNativeTabGroups,openBridge,taskGroupLabel,groupablePage,EXTENSION_ID,CONTROL_URL};
