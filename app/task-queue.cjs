'use strict';

// Tasks own their pages, not the complete environment. Shared identity requests
// have a separate, process-local FIFO lock; queue entries never contain actions.
const PENDING = new Set(['active', 'waiting_confirmation', 'ready', 'queued']);
const HOLDING = new Set(['active', 'waiting_confirmation', 'ready']);
function createTaskQueue({getTasks, changed = () => {}, now = Date.now}) {
  const listeners = new Set();
  const resources = new Map();
  // Transport teardown revokes the old connection, but never gives another
  // task its pending wallet request. Only the same task can be reclaimed.
  const disconnectedOwners = new Set();
  const error = (code, message, details = {}) => Object.assign(Error(message), {code, details});
  const pending = task => !!task?.owner && PENDING.has(task.status);
  const holding = task => !!task?.owner && HOLDING.has(task.status);
  const order = (a, b) => (Number(a.queueSequence) || 0) - (Number(b.queueSequence) || 0);
  const holders = () => getTasks().filter(holding).sort(order);
  const current = () => holders()[0] || null; // Legacy display helper, never authorization.
  const queued = () => getTasks().filter(t => pending(t) && t.status === 'queued')
    .sort(order);
  const pages = task => [...new Set([...(task.pageIds || []), task.pageId].filter(Boolean))];
  const sharedPage = (a, b) => pages(a).find(id => pages(b).includes(id));
  const touch = task => { task.updatedAt = new Date(now()).toISOString(); };
  function status(task) {
    const position = task.status === 'queued' ? queued().indexOf(task) + 1 : 0;
    return {taskId:task.id, groupId:task.id, status:task.status, queued:task.status === 'queued',
      ready:task.status === 'ready', queuePosition:position, humanPaused:!!task.humanPaused,
      waitingFor:task.waitingFor || null, connectionDetached:!!task.owner && disconnectedOwners.has(task.owner)};
  }
  function notify() { changed(); for (const listener of [...listeners]) listener(); }
  function promote() {
    const admitted = holders(), blocked = [];
    for (const task of queued()) {
      // An older task waiting for several pages reserves its place on each of
      // them, while unrelated pages remain available to later tasks.
      const pageId = [...admitted, ...blocked].map(other => sharedPage(task, other)).find(Boolean);
      if (pageId) { task.waitingFor = 'page:' + pageId; blocked.push(task); continue; }
      task.status = 'ready';
      if (task.waitingFor?.startsWith('page:')) task.waitingFor = null;
      touch(task); admitted.push(task);
    }
  }
  function assertOwner(task, owner) {
    if (disconnectedOwners.has(owner))
      throw error('CONNECTION_CLOSED', '原连接已断开，请从新连接恢复原任务并重新读取页面');
    if (pending(task) && task.owner !== owner)
      throw error('TASK_BUSY', '任务仍由另一个连接占用，不能抢占或释放');
  }
  function assertClaimable(task, owner) {
    if (disconnectedOwners.has(owner))
      throw error('CONNECTION_CLOSED', '原连接已断开，请从新连接恢复原任务并重新读取页面');
    if (pending(task) && task.owner !== owner && !disconnectedOwners.has(task.owner))
      throw error('TASK_BUSY', '任务仍由另一个连接占用，不能抢占或释放');
  }
  function disconnect(owner, projectId) {
    const tasks=getTasks().filter(task=>pending(task)&&task.owner===owner&&task.projectId===projectId);
    disconnectedOwners.add(owner);
    for(const task of tasks)touch(task);
    notify();return tasks;
  }
  function claim(task, owner) {
    assertClaimable(task, owner);
    if(pending(task)&&task.owner!==owner){
      const previous=task.owner;
      // Transfer the reservation atomically, without promoting waiters or
      // replaying an action. Human-control state stays on the original task.
      for(const resource of resources.values()){
        for(const entry of [resource.holder,...resource.waiters])
          if(entry?.task===task&&entry.owner===previous)entry.owner=owner;
      }
      task.owner=owner;
    }
    if (!pending(task)) {
      clearTaskResources(task);
      task.owner = owner;
      task.queueSequence = 1 + Math.max(0, ...getTasks().map(t => Number(t.queueSequence) || 0));
      task.status = 'queued'; task.waitingFor = null;
      task.leaseUntil = 0; // Compatibility only; time cannot release a wallet request.
    }
    promote();
    if (task.status === 'ready') task.status = 'active';
    touch(task);
    notify();
    return task;
  }
  function requireAdmission(task, owner) {
    assertOwner(task, owner);
    if (task.owner !== owner || !pending(task))
      throw error('LEASE_EXPIRED', '任务未持有执行权，请先恢复任务并重新读取页面');
    if (task.status === 'queued' || task.status === 'ready')
      throw error('TASK_QUEUED', task.status === 'ready' ? '任务已轮到，请先恢复任务' : '此任务的页面正在被使用，请等待后恢复', status(task));
    return task;
  }
  function requireCurrent(task, owner) {
    requireAdmission(task, owner);
    if (task.humanPaused)
      throw error('HUMAN_CONTROL', '本机用户已接手此任务，请交回 AI 后重新读取页面', status(task));
    return task;
  }
  function finish(task, owner, finalStatus = 'released') {
    assertOwner(task, owner);
    if (!['released', 'completed', 'cancelled', 'suspended'].includes(finalStatus)) throw error('INVALID_ARGUMENT', '任务结束状态不正确');
    clearTaskResources(task);
    task.owner = null; task.leaseUntil = 0; task.status = finalStatus; task.waitingFor = null; task.humanPaused = false;
    touch(task);
    promote(); notify(); return status(task);
  }
  function waiting(task, owner, reason = 'wallet_confirmation') {
    // Recording a pending request must also work if human takeover happened
    // while that request was in flight; it does not dispatch a new action.
    requireAdmission(task, owner);
    task.status = reason ? 'waiting_confirmation' : 'active';
    task.waitingFor = reason ? String(reason).slice(0, 80) : null;
    touch(task); notify(); return status(task);
  }
  function suspendAll(owner) {
    for (const task of getTasks()) if (pending(task) && (!owner || task.owner === owner)) {
      clearTaskResources(task);
      task.owner = null; task.leaseUntil = 0; task.status = 'suspended'; task.waitingFor = null;
      touch(task);
    }
    promote(); notify();
  }
  function waitForTurn(task, owner, {signal} = {}) {
    return new Promise((resolve, reject) => {
      let done = false;
      const cleanup = () => { listeners.delete(check); signal?.removeEventListener('abort', aborted); };
      const fail = failure => { if (done) return; done = true; cleanup(); reject(failure); };
      const aborted = () => {
        if (done) return;
        done = true; cleanup();
        if (pending(task) && task.owner === owner) finish(task, owner, 'cancelled');
        reject(error('TASK_CANCELLED', '排队任务已取消，没有发送操作'));
      };
      const check = () => {
        if (done) return;
        if (!pending(task) || task.owner !== owner) return fail(error('TASK_CANCELLED', '任务已经取消或释放'));
        if (holding(task) && !task.humanPaused) {
          done = true; cleanup();
          try { claim(task, owner); resolve(task); } catch (e) { reject(e); }
        }
      };
      if (signal?.aborted) return aborted();
      listeners.add(check); signal?.addEventListener('abort', aborted, {once:true}); check();
    });
  }
  function setPaused(taskId, paused) {
    const task = getTasks().find(t => t.id === taskId);
    if (!task) throw error('TASK_NOT_FOUND', '没有找到要接手的任务');
    task.humanPaused = paused; touch(task); notify(); return status(task);
  }
  function pagesChanged(task, owner, {observed=false} = {}) {
    (observed ? requireAdmission : requireCurrent)(task, owner);
    promote(); notify(); return status(task);
  }
  function resourceKey(value) {
    if (typeof value !== 'string' || !value.trim() || value.length > 160)
      throw error('INVALID_ARGUMENT', '共享资源名称不正确');
    return value.trim();
  }
  const validEntry = entry => entry && getTasks().includes(entry.task) && holding(entry.task) && entry.task.owner === entry.owner;
  const isEntry = (entry, task, owner) => entry?.task === task && entry.owner === owner;
  function clearResourceWaiting(task, key) {
    if (task.waitingFor === 'resource:' + key) { task.waitingFor = null; touch(task); }
  }
  function refreshResource(key, resource) {
    let updated = false;
    if (resource.holder && !validEntry(resource.holder)) { resource.holder = null; updated = true; }
    const waiting = resource.waiters.filter(validEntry);
    if (waiting.length !== resource.waiters.length) { resource.waiters = waiting; updated = true; }
    if (!resource.holder && resource.waiters.length) {
      resource.holder = resource.waiters.shift();
      clearResourceWaiting(resource.holder.task, key); updated = true;
    }
    return updated;
  }
  function holderInfo(key, entry) {
    if (!entry) return null;
    const {task, owner} = entry;
    return {resourceKey:key, taskId:task.id, groupId:task.id, name:task.name || '',
      projectId:task.projectId, owner, status:task.status, humanPaused:!!task.humanPaused};
  }
  function resourceOwner(value) {
    const key = resourceKey(value), resource = resources.get(key);
    if (!resource) return null;
    if (refreshResource(key, resource)) notify();
    return holderInfo(key, resource.holder);
  }
  function acquireResource(task, owner, value) {
    requireCurrent(task, owner);
    const key = resourceKey(value);
    let resource = resources.get(key);
    if (!resource) { resource = {holder:null, waiters:[]}; resources.set(key, resource); }
    let updated = refreshResource(key, resource);
    if (!resource.holder) { resource.holder = {task, owner}; updated = true; }
    if (isEntry(resource.holder, task, owner)) {
      clearResourceWaiting(task, key);
      if (updated) notify();
      return {ok:true, acquired:true, ...holderInfo(key, resource.holder)};
    }
    if (!resource.waiters.some(entry => isEntry(entry, task, owner))) {
      resource.waiters.push({task, owner}); updated = true;
    }
    if (task.waitingFor !== 'resource:' + key) { task.waitingFor = 'resource:' + key; touch(task); updated = true; }
    const holder = holderInfo(key, resource.holder);
    const details = {resourceKey:key, waitingFor:task.waitingFor, holder,
      holderTaskId:holder.taskId, holderGroupId:holder.groupId, holderName:holder.name,
      resourceQueuePosition:resource.waiters.findIndex(entry => isEntry(entry, task, owner)) + 1};
    if (updated) notify();
    throw error('TASK_RESOURCE_BUSY', '共享身份资源正在由另一任务使用，请等待该任务释放后重试', details);
  }
  function releaseResource(task, owner, value) {
    assertOwner(task, owner);
    if (!pending(task) || task.owner !== owner)
      throw error('LEASE_EXPIRED', '任务未持有执行权，不能释放共享资源');
    const key = resourceKey(value), resource = resources.get(key);
    if (!resource) return {ok:true, released:false, resourceKey:key, holder:null};
    let released = false;
    if (isEntry(resource.holder, task, owner)) { resource.holder = null; released = true; }
    const remaining = resource.waiters.filter(entry => !isEntry(entry, task, owner));
    if (remaining.length !== resource.waiters.length) { resource.waiters = remaining; released = true; }
    clearResourceWaiting(task, key);
    const updated = refreshResource(key, resource);
    if (!resource.holder && !resource.waiters.length) resources.delete(key);
    if (released || updated) notify();
    return {ok:true, released, resourceKey:key, holder:holderInfo(key, resource.holder)};
  }
  function clearTaskResources(task) {
    for (const [key, resource] of resources) {
      if (resource.holder?.task === task) resource.holder = null;
      resource.waiters = resource.waiters.filter(entry => entry.task !== task);
      clearResourceWaiting(task, key);
      refreshResource(key, resource);
      if (!resource.holder && !resource.waiters.length) resources.delete(key);
    }
  }
  function waitForResource(task, owner, value, {signal} = {}) {
    const key = resourceKey(value);
    return new Promise((resolve, reject) => {
      let done = false, checking = false;
      const cleanup = () => { listeners.delete(check); signal?.removeEventListener('abort', aborted); };
      const fail = failure => { if (done) return; done = true; cleanup(); reject(failure); };
      const aborted = () => {
        if (done) return;
        done = true; cleanup();
        if (pending(task) && task.owner === owner) releaseResource(task, owner, key);
        reject(error('TASK_CANCELLED', '共享资源等待已取消，没有发送操作'));
      };
      const check = () => {
        if (done || checking) return;
        if (!pending(task) || task.owner !== owner) return fail(error('TASK_CANCELLED', '任务已经取消或释放'));
        if (task.humanPaused || task.status === 'queued' || task.status === 'ready') return;
        checking = true;
        try {
          const result = acquireResource(task, owner, key);
          done = true; cleanup(); resolve(result);
        } catch (failure) { if (failure.code !== 'TASK_RESOURCE_BUSY') fail(failure); }
        finally { checking = false; }
      };
      if (signal?.aborted) return aborted();
      listeners.add(check); signal?.addEventListener('abort', aborted, {once:true}); check();
    });
  }
  return {claim, assertClaimable, disconnect, requireCurrent, finish, waiting, suspendAll, waitForTurn, current, holders, pending, holding, status,
    acquireResource, releaseResource, resourceOwner, waitForResource, pagesChanged,
    requireObservedOwner:requireAdmission,
    pause:taskId=>setPaused(taskId,true), resume:taskId=>setPaused(taskId,false),
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); }};
}
function createQueuedRecipeRunner({state,execute,onProgress=()=>{},projectId='local'}) {
  const jobs=new Map();
  function run(recipe,secrets,options={}) {
    const jobId=options.jobId || require('node:crypto').randomUUID();
    if(jobs.has(jobId))return Promise.reject(Object.assign(Error('流程请求正在执行'),{code:'JOB_BUSY'}));
    const deadlineAt=options.deadlineAt;
    const timedOut=()=>Object.assign(Error('流程请求已超时，未继续发送操作；已发送的动作请核对实际状态'),{code:'REQUEST_TIMEOUT',jobId});
    if(deadlineAt!==undefined&&(!Number.isSafeInteger(deadlineAt)||deadlineAt<=0))return Promise.reject(Object.assign(Error('流程请求期限不正确'),{code:'INVALID_ARGUMENT'}));
    if(deadlineAt!==undefined&&Date.now()>=deadlineAt)return Promise.reject(timedOut());
    const owner='recipe-'+require('node:crypto').randomUUID(),controller=new AbortController();
    const task=state.start({owner,projectId:options.projectId||projectId,pageId:options.pageId||null,name:recipe.name,kind:'recipe'});
    task.recipeId=recipe.id;state.persist();
    const job={jobId,task,controller,promise:null,timer:null,deadlineExpired:false,cancelRequested:false,detached:false,executionStarted:false,endWaiting:null};jobs.set(jobId,job);
    const expire=()=>{job.deadlineExpired=true;controller.abort();};
    const checkDeadline=()=>{if(deadlineAt!==undefined&&Date.now()>=deadlineAt){expire();throw timedOut();}};
    if(deadlineAt!==undefined)job.timer=setTimeout(expire,Math.max(0,deadlineAt-Date.now()));
    const progress=()=>onProgress({jobId,taskId:task.id,...state.queue.status(task),needsUser:task.status==='waiting_confirmation',
      label:task.humanPaused?'本机用户已接手此任务':task.status==='queued'?'流程已排队，等待页面释放':task.waitingFor==='resource:identity'?'流程已排队，等待共享账号或钱包释放':task.status==='waiting_confirmation'?'流程等待本人处理；处理后请结束本任务，剩余步骤不会自动重放':'正在执行流程'});
    const unsubscribe=state.queue.subscribe(progress);progress();
    job.promise=(async()=>{
      let succeeded=false;
      try{
        await state.queue.waitForTurn(task,owner,{signal:controller.signal});
        await state.queue.waitForResource(task,owner,'identity',{signal:controller.signal});
        checkDeadline();
        if(controller.signal.aborted)throw Object.assign(Error('流程已取消'),{code:'TASK_CANCELLED'});
        job.executionStarted=true;
        const result=await execute(recipe,secrets,controller.signal,{...options,jobId,taskId:task.id,groupId:task.id});
        checkDeadline();
        if(controller.signal.aborted)throw Object.assign(Error('流程已取消；已发送的动作需要核对实际状态'),{code:'TASK_CANCELLED'});
        succeeded=true;
        return {...result,jobId,taskId:task.id};
      }catch(error){
        if(error.code!=='AUTHORIZATION_REQUIRED'||job.cancelRequested||job.detached)throw job.deadlineExpired?timedOut():error;
        // The submitted wallet request may still be open. Do not grant the
        // shared identity to another task just because its recipe stopped here.
        // The owner finishes the request locally, then explicitly ends this
        // waiting job; no saved step is retried or automatically resumed.
        state.waiting(task,owner,error.walletPolicy?'wallet_confirmation':'owner_confirmation');
        await new Promise((resolve,reject)=>{
          job.endWaiting=()=>reject(Object.assign(Error('等待确认的流程已结束；剩余步骤未重放'),{code:'TASK_CANCELLED'}));
          if(job.cancelRequested||job.detached)job.endWaiting();
        });
      }finally{
        clearTimeout(job.timer);job.endWaiting=null;
        unsubscribe();
        // An in-flight execution holds the task until its actual Promise settles.
        if(state.queue.pending(task)&&task.owner===owner){
          if(job.detached&&job.executionStarted){
            // An uncertain sent action retains its identity/page reservation.
            // Recovery claims the same task; no recipe step is replayed.
            task.connectionRecoveryOnly=true;
            state.waiting(task,owner,'connection_result_unknown');
            state.queue.disconnect(owner,task.projectId);state.persist();
          }else state.release(task,owner,succeeded?'completed':'cancelled');
        }
        jobs.delete(jobId);
      }
    })();
    return job.promise;
  }
  function cancel(jobId,{reason='user'}={}){
    const job=jobs.get(jobId);
    if(job){
      if(reason==='deadline')job.deadlineExpired=true;
      if(reason==='user')job.cancelRequested=true;
      if(reason==='owner-session-closed')job.detached=true;
      job.controller.abort();
      // Losing a caller or its deadline does not resolve the actual wallet
      // request. Only an explicit owner end/close may surrender this task.
      if(job.cancelRequested||job.detached)job.endWaiting?.();
    }
    return {ok:true,cancelled:!!job,jobId,keptWaiting:!!job&&job.task.status==='waiting_confirmation'&&!job.cancelRequested};
  }
  return {run,cancel,has:()=>jobs.size>0,list:()=>[...jobs.values()].map(j=>({jobId:j.jobId,...state.queue.status(j.task)})),
    async close(){const pending=[...jobs.values()];for(const job of pending)cancel(job.jobId);await Promise.allSettled(pending.map(job=>job.promise));}};
}
module.exports = {createTaskQueue,createQueuedRecipeRunner};
