'use strict';

// Resource keys are resolved only when a task's previous command has finished.
// A bind/new-tab can therefore change its page without leaving queued commands
// protected by the old page's lock. Unrelated pages never wait on that task.
function createPageCommandScheduler() {
  const pending = [], active = new Set();
  let activeCount = 0, pumping = false;
  function pump() {
    if (pumping) return;
    pumping = true;
    try {
      const blocked = new Set();
      for (let i = 0; i < pending.length;) {
        const job = pending[i];
        if (job.exclusive) {
          if (!activeCount && i === 0) start(job, i, []);
          break;
        }
        let keys = job.taskKeys;
        if (!keys.some(key => active.has(key) || blocked.has(key))) {
          try { keys = [...new Set([...keys, ...job.resolveKeys()])]; }
          catch (error) { pending.splice(i, 1); job.reject(error); continue; }
        }
        if (active.has('*') || keys.some(key => active.has(key) || blocked.has(key))) {
          keys.forEach(key => blocked.add(key)); i++; continue;
        }
        start(job, i, keys);
      }
    } finally { pumping = false; }
  }
  function start(job, index, keys) {
    pending.splice(index, 1);
    job.signal?.removeEventListener('abort',job.abort);
    if (job.exclusive) keys = ['*'];
    keys.forEach(key => active.add(key)); activeCount++;
    Promise.resolve().then(job.work).then(job.resolve, job.reject).finally(() => {
      keys.forEach(key => active.delete(key)); activeCount--; pump();
    });
  }
  function run({taskKeys = [], resolveKeys = () => [], exclusive = false, signal} = {}, work) {
    return new Promise((resolve, reject) => {
      const job={taskKeys, resolveKeys, exclusive, work, resolve, reject,signal};
      job.abort=()=>{const index=pending.indexOf(job);if(index<0)return;pending.splice(index,1);signal.removeEventListener('abort',job.abort);reject(Object.assign(Error('调用已取消，未进入执行'),{code:'REQUEST_CANCELLED'}));pump();};
      if(signal?.aborted)return reject(Object.assign(Error('调用已取消，未进入执行'),{code:'REQUEST_CANCELLED'}));
      pending.push(job);signal?.addEventListener('abort',job.abort,{once:true});pump();
    });
  }
  return {run};
}

// This coordinates commands, not authorization or a complete wallet session.
// Every wallet confirmation still needs its own fresh observation and approval.
function needsIdentityLane(method, input, url, elements = []) {
  if(method==='close_tab'||method==='release')return true;
  if (!['act', 'batch', 'upload', 'dialog', 'navigate'].includes(method)) return false;
  if ([url, input.url].some(value => /^chrome-extension:/i.test(value || ''))) return true;
  if (method === 'dialog') return true;
  const steps = method === 'batch' ? input.actions : [input];
  return (Array.isArray(steps) ? steps : []).some(step => {
    if (step.action === 'secret') return true;
    const ref = step.ref || step.target?.ref;
    const known = ref ? elements.find(element => element.ref === ref)
      : step.target?.name ? elements.find(element => element.name === step.target.name)
      : step.target?.selector ? elements.find(element => element.selector === step.target.selector) : null;
    // Unknown click targets remain conservative; observed ordinary buttons use
    // independent page lanes. Never trust a caller-supplied name over the ref.
    if (!known) return ['click','check','press'].includes(step.action);
    return /钱包|连接|登录|登入|登出|退出登录|退出账号|切换.*(?:账|帐)号|解锁|签名|授权|确认|支付|转账|提交|wallet|connect|sign[ -]?(?:in|out)|log[ -]?(?:in|out)|switch.*account|unlock|sign\b|approve|confirm|transfer|pay\b|submit/i.test(known.name || '');
  });
}
// Persistent identity ownership is narrower than a single command's lane.
// A normal form Submit/Confirm must not hold shared cookies or the wallet
// until the task ends. Unknown targets retain the short command lane only;
// DOM authorization and known-wallet origin checks still apply independently.
function needsIdentitySession(method,input,url,elements=[]) {
  if (!['act','batch','upload','dialog','navigate'].includes(method)) return false;
  if ([url,input.url].some(value=>/^chrome-extension:/i.test(value||''))) return true;
  const steps=method==='batch'?input.actions:[input];
  return (Array.isArray(steps)?steps:[]).some(step=>{
    if(step.action==='secret')return true;
    if(!['click','check','press'].includes(step.action))return false;
    const ref=step.ref||step.target?.ref;
    const known=ref?elements.find(e=>e.ref===ref):step.target?.name?elements.find(e=>e.name===step.target.name):step.target?.selector?elements.find(e=>e.selector===step.target.selector):null;
    return !!known&&/钱包|登录|登入|登出|退出登录|退出账号|切换.*(?:账|帐)号|解锁|签名|授权|支付|转账|wallet|sign[ -]?(?:in|out)|log[ -]?(?:in|out)|switch.*account|unlock|sign\b|approve|transfer|pay\b/i.test(known.name||'');
  });
}
module.exports = {createPageCommandScheduler, needsIdentityLane, needsIdentitySession};
