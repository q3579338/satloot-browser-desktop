const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {EventEmitter}=require('node:events');
const {createAgentState}=require('../app/agent-state.cjs');
const {createQueuedRecipeRunner}=require('../app/task-queue.cjs');
const {createAgentBrowser}=require('../app/agent-browser.cjs');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const defer=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
const makeState=options=>createAgentState({profile:{id:crypto.randomUUID()},seal:JSON.stringify,unseal:JSON.parse,...options});
const start=(state,owner='one',projectId='qa',pageId=crypto.randomUUID())=>state.start({owner,projectId,pageId,name:owner});

test('same-page tasks are FIFO across commands, and the next task requires explicit resume',()=>{
  const state=makeState(),a=start(state,'a'),b=start(state,'b','qa',a.pageId);
  assert.equal(a.status,'active');assert.equal(b.status,'queued');assert.equal(state.publicTask(b).queuePosition,1);
  state.claim(b,'b');assert.equal(b.status,'queued');
  assert.throws(()=>state.requireOwner(b,'b'),{code:'TASK_QUEUED'});
  state.release(a,'a');assert.equal(b.status,'ready');
  const c=start(state,'c','qa',a.pageId);assert.equal(c.status,'queued');
  assert.throws(()=>state.requireOwner(b,'b'),{code:'TASK_QUEUED'});
  state.claim(b,'b');assert.equal(b.status,'active');state.release(b,'b');
  state.claim(c,'c');assert.equal(c.status,'active');
});

test('independent environments have independent holders; queue and project ownership cannot be stolen',()=>{
  const s=makeState(),other=makeState(),a=start(s,'a','alpha'),b=start(s,'b','beta');
  assert.equal(start(other,'x').status,'active');
  assert.equal(b.status,'active');assert.equal(s.requireOwner(b,'b'),b);assert.deepEqual(s.queue.holders(),[a,b]);
  assert.throws(()=>s.claim(a,'b'),{code:'TASK_BUSY'});
  assert.throws(()=>s.release(b,'a'),{code:'TASK_BUSY'});
  assert.throws(()=>s.task(a.id,'beta'),{code:'TASK_NOT_FOUND'});
  s.release(b,'b','cancelled');assert.equal(s.queue.current(),a);
});

test('wallet confirmation keeps the complete task past old lease expiry and across multiple bound pages',()=>{
  const s=makeState(),a=start(s,'a'),b=start(s,'b','qa',a.pageId),first=a.pageId;
  s.bindPage(a,'a','wallet-page');s.claim(a,'a','second-web-page');
  assert.deepEqual(a.pageIds,[first,'wallet-page','second-web-page']);
  s.waiting(a,'a','wallet_confirmation');a.leaseUntil=Date.now()-999999;s.expire();
  assert.equal(a.status,'waiting_confirmation');assert.equal(s.alive(a),true);
  s.claim(b,'b');assert.equal(b.status,'queued');assert.equal(s.queue.current(),a);
  s.release(a,'a','cancelled');assert.equal(b.status,'ready');
});

test('restart preserves task/page records but clears admissions without replay or automatic promotion',()=>{
  const folder=path.resolve(__dirname,'../evidence/test-data/task-queue-'+crypto.randomUUID());
  fs.mkdirSync(folder,{recursive:true});fs.writeFileSync(path.join(folder,'.satloot-test'),'Synthetic task metadata only');
  const first=makeState({folder}),a=start(first,'a'),b=start(first,'b');first.waiting(a,'a','wallet_confirmation');
  const restored=makeState({folder});
  assert.equal(restored.queue.current(),null);
  for(const task of restored.data.tasks){assert.equal(task.status,'suspended');assert.equal(task.owner,null);}
  assert.equal(restored.task(b.id,'qa').pageId,b.pageId);
  assert.throws(()=>restored.requireOwner(restored.task(a.id,'qa'),'a'),{code:'LEASE_EXPIRED'});
  restored.claim(restored.task(a.id,'qa'),'new-connection');assert.equal(restored.task(a.id,'qa').status,'active');
});

test('recipes share page admission; queued cancellation sends no execution',async()=>{
  const state=makeState(),a=start(state,'a'),executed=[];
  const runner=createQueuedRecipeRunner({state,execute:async recipe=>{executed.push(recipe.id);return {ok:true};}});
  const promise=runner.run({id:'recipe',name:'Synthetic recipe'},{},{jobId:'queued',pageId:a.pageId});
  const rejection=assert.rejects(promise,{code:'TASK_CANCELLED'});
  assert.equal(runner.list()[0].status,'queued');assert.deepEqual(executed,[]);
  runner.cancel('queued');await rejection;assert.deepEqual(executed,[]);assert.equal(state.queue.current(),a);
  const next=runner.run({id:'next',name:'Synthetic next'},{},{jobId:'next',pageId:a.pageId});
  state.release(a,'a');assert.equal((await next).ok,true);assert.deepEqual(executed,['next']);
  await runner.close();
});

test('cancelling a running recipe keeps ownership until its real execution settles',async()=>{
  const state=makeState(),held=defer(),started=defer();
  const runner=createQueuedRecipeRunner({state,execute:async()=>{started.resolve();await held.promise;return {ok:true};}});
  const promise=runner.run({id:'one',name:'Held recipe'},{},{jobId:'active'});
  const rejection=assert.rejects(promise,{code:'TASK_CANCELLED'});await started.promise;
  const b=start(state,'b');runner.cancel('active');await tick();
  assert.equal(b.status,'active');assert.equal(state.queue.current().kind,'recipe');
  assert.throws(()=>state.queue.acquireResource(b,'b','identity'),{code:'TASK_RESOURCE_BUSY'});
  held.resolve();await rejection;assert.equal(state.queue.resourceOwner('identity').taskId,b.id);await runner.close();
});

test('recipe awaiting wallet confirmation keeps its whole task until explicit end and never replays steps',async()=>{
  const state=makeState(),progress=[];let executions=0;
  const runner=createQueuedRecipeRunner({state,onProgress:value=>progress.push(value),execute:async()=>{
    executions++;throw Object.assign(Error('Synthetic wallet needs owner confirmation'),{code:'AUTHORIZATION_REQUIRED',walletPolicy:'confirm'});
  }});
  const promise=runner.run({id:'wallet',name:'Synthetic wallet recipe'},{},{jobId:'wallet'});
  const rejection=assert.rejects(promise,{code:'TASK_CANCELLED'});await tick();
  const held=state.queue.current(),b=start(state,'b');
  assert.equal(held.status,'waiting_confirmation');assert.equal(held.waitingFor,'wallet_confirmation');
  held.leaseUntil=Date.now()-999999;state.expire();await tick();
  assert.equal(b.status,'active');assert.throws(()=>state.queue.acquireResource(b,'b','identity'),{code:'TASK_RESOURCE_BUSY'});
  assert.equal(executions,1);assert.equal(runner.list()[0].status,'waiting_confirmation');
  assert(progress.some(value=>value.status==='waiting_confirmation'&&value.needsUser));
  runner.cancel('wallet');await rejection;
  assert.equal(state.queue.resourceOwner('identity').taskId,b.id);assert.equal(executions,1);assert.equal(runner.has(),false);await runner.close();
});

test('an expired recipe is rejected before admission; queued deadline cancels without execution',async()=>{
  const state=makeState(),a=start(state,'a');let executions=0;
  const runner=createQueuedRecipeRunner({state,execute:async()=>{executions++;return {ok:true};}});
  await assert.rejects(runner.run({id:'expired',name:'Expired'},{},{deadlineAt:Date.now()-1}),{code:'REQUEST_TIMEOUT'});
  assert.equal(state.data.tasks.length,1);
  await assert.rejects(runner.run({id:'queued',name:'Queued deadline'},{},{jobId:'queued',pageId:a.pageId,deadlineAt:Date.now()+20}),{code:'REQUEST_TIMEOUT'});
  assert.equal(executions,0);assert.equal(state.queue.current(),a);assert.equal(runner.has(),false);await runner.close();
});

test('recipe checks its absolute deadline on admission even before the timeout callback fires',async t=>{
  const state=makeState(),a=start(state,'a');let clock=Date.now(),executions=0;
  t.mock.method(Date,'now',()=>clock);
  const runner=createQueuedRecipeRunner({state,execute:async()=>{executions++;return {ok:true};}});
  const promise=runner.run({id:'queued',name:'Admission deadline'},{},{pageId:a.pageId,deadlineAt:clock+60000});
  const rejection=assert.rejects(promise,{code:'REQUEST_TIMEOUT'});
  clock+=60001;state.release(a,'a');await rejection;
  assert.equal(executions,0);assert.equal(runner.has(),false);await runner.close();
});

test('in-flight recipe deadline stops followups but retains ownership until its real promise settles',async()=>{
  const state=makeState(),started=defer(),stopped=defer(),held=defer();
  const runner=createQueuedRecipeRunner({state,execute:async(recipe,secrets,signal)=>{
    signal.addEventListener('abort',()=>stopped.resolve(),{once:true});started.resolve();await held.promise;return {ok:true};
  }});
  const promise=runner.run({id:'one',name:'In flight deadline'},{},{deadlineAt:Date.now()+20});
  const rejection=assert.rejects(promise,{code:'REQUEST_TIMEOUT'});await started.promise;const b=start(state,'b');
  await stopped.promise;assert.equal(b.status,'active');assert.throws(()=>state.queue.acquireResource(b,'b','identity'),{code:'TASK_RESOURCE_BUSY'});
  held.resolve();await rejection;assert.equal(state.queue.resourceOwner('identity').taskId,b.id);await runner.close();
});

test('wallet waiting survives recipe deadline and lost caller; explicit user cancellation ends it',async()=>{
  const state=makeState();let executions=0;
  const runner=createQueuedRecipeRunner({state,execute:async()=>{executions++;throw Object.assign(Error('Synthetic wallet confirmation'),{code:'AUTHORIZATION_REQUIRED',walletPolicy:'confirm'});}});
  const promise=runner.run({id:'wallet',name:'Wallet waiting'},{},{jobId:'wallet',deadlineAt:Date.now()+20});
  const rejection=assert.rejects(promise,{code:'TASK_CANCELLED'});await tick();const b=start(state,'b');
  await new Promise(resolve=>setTimeout(resolve,30));
  assert.equal(state.queue.current().status,'waiting_confirmation');assert.equal(b.status,'active');
  assert.throws(()=>state.queue.acquireResource(b,'b','identity'),{code:'TASK_RESOURCE_BUSY'});
  assert.equal(runner.cancel('wallet',{reason:'deadline'}).keptWaiting,true);
  assert.equal(runner.cancel('wallet',{reason:'transport-cancelled'}).keptWaiting,true);
  await tick();assert.equal(b.waitingFor,'resource:identity');assert.equal(executions,1);
  runner.cancel('wallet',{reason:'user'});await rejection;assert.equal(state.queue.resourceOwner('identity').taskId,b.id);await runner.close();
});

function browserFixture(options={}) {
  const context=new EventEmitter(),pages=new Map();let created=0,navigations=0,actions=0,pressed=0,actionGate=null;
  function page(id,url='https://synthetic.satloot.test/') {
    const p=new EventEmitter();let current=url;
    Object.assign(p,{url:()=>current,isClosed:()=>false,opener:async()=>null,goto:async value=>{navigations++;current=value;},keyboard:{press:async()=>{pressed++;}},id});
    pages.set(id,p);return p;
  }
  const initial=page('first');context.newPage=async()=>{created++;return page('new-'+created,'about:blank');};context.pages=()=>[...pages.values()];
  const view={id:p=>p.id,epoch:()=>1,getPage:id=>pages.get(id),state:()=>({pages:[...pages.keys()].map(id=>({id}))}),pageAdded(){},dialog:()=>null};
  const state=makeState();
  const browser=createAgentBrowser({context,view,state,profile:{id:'fixture',extensions:[]},isRunning:()=>false,getActive:()=>initial,
    ...(options.policy?{evaluateWalletPolicy:options.policy}:{}),evaluateDOM:async source=>{
      const input=JSON.parse(source.match(/\)\((\{.*\}),function isRecoveryPage/s)?.[1]);
      if(input.kind==='action'){
        if(options.approval&&!input.approved)return {approval:{name:'Confirm transfer'}};
        if(actionGate){const held=actionGate;actionGate=null;await held.promise;}
        actions++;return options.press?{press:true}:{applied:true};
      }
      return {title:'Synthetic',text:'Synthetic',documentId:'doc',revision:0,elements:[{ref:'one',name:options.approval?'Confirm transfer':'Increment',role:'button'}],dialogs:[],alerts:[],login:'unknown',loading:false};
    }});
  return {browser,state,page,context,counts:()=>({created,navigations,actions}),keyboardCount:()=>pressed,holdAction(){return actionGate=defer();}};
}
const meta={projectId:'qa'};

test('cancellation after DOM key validation does not send the following keyboard action',async()=>{
  const f=browserFixture({press:true}),b=f.browser;
  try{
    const started=await b.command('start_task',{pageId:'first'},'a',{},meta),held=f.holdAction();
    const action=b.command('act',{taskId:started.task.id,observationId:started.observationId,action:'press',ref:'one',value:'Tab'},'a',{}, {...meta,requestId:'cancel-key'});
    await tick();b.cancelRequest('cancel-key');held.resolve();
    assert.equal((await action).code,'REQUEST_CANCELLED');assert.equal(f.keyboardCount(),0);
  }finally{await b.close();}
});

test('same-page queued start never navigates; resume and bind explicitly continue only after release',async()=>{
  const f=browserFixture(),b=f.browser;
  try{
    const a=await b.command('start_task',{pageId:'first'},'a',{},meta);
    const queued=await b.command('start_task',{pageId:'first',url:'https://synthetic.satloot.test/later'},'b',{},meta);
    assert.equal(queued.queued,true);assert.equal(queued.queuePosition,1);assert.deepEqual(f.counts(),{created:0,navigations:0,actions:0});
    assert.equal((await b.command('navigate',{taskId:queued.taskId,url:'https://synthetic.satloot.test/blocked'},'b',{},meta)).code,'TASK_QUEUED');
    await b.command('release',{taskId:a.task.id},'a',{},meta);
    const resumed=await b.command('resume_task',{taskId:queued.taskId},'b',{},meta);
    assert.equal(resumed.recovered,true);assert.deepEqual(f.counts(),{created:0,navigations:0,actions:0});
    const bound=await b.command('bind_tab',{taskId:queued.taskId,newTab:true,url:'https://synthetic.satloot.test/chosen'},'b',{},meta);
    assert.notEqual(bound.ok,false,bound.error);assert.deepEqual(f.counts(),{created:1,navigations:1,actions:0});
  }finally{await b.close();}
});

test('request cancellation and local release cannot grant the next task while an old action is in flight',async()=>{
  const f=browserFixture(),b=f.browser;
  try{
    const a=await b.command('start_task',{pageId:'first'},'a',{},meta),held=f.holdAction();
    const action=b.command('act',{taskId:a.task.id,observationId:a.observationId,action:'click',ref:'one'},'a',{}, {...meta,requestId:'held'});
    await tick();b.cancelRequest('held');const released=b.localRelease(a.task.id);
    const queued=await b.command('start_task',{pageId:'first'},'b',{},meta);
    assert.equal(queued.queued,true);assert.equal(f.state.queue.current().id,a.task.id);
    held.resolve();assert.equal((await action).code,'TASK_STOPPED');await released;
    assert.equal(f.state.task(queued.taskId,'qa').status,'ready');assert.equal(f.counts().actions,1);
  }finally{await b.close();}
});

test('wallet approval remains explicit while an unrelated page group can start',async()=>{
  const f=browserFixture({approval:true,policy:async()=>({decision:'auto'})}),b=f.browser;
  try{
    const a=await b.command('start_task',{pageId:'first'},'a',{},meta);
    const response=await b.command('act',{taskId:a.task.id,observationId:a.observationId,action:'click',ref:'one',approved:true},'a',{},meta);
    assert.equal(response.code,'AUTHORIZATION_REQUIRED');assert.equal(f.counts().actions,0);
    assert.equal(f.state.task(a.task.id,'qa').status,'waiting_confirmation');
    const parallel=await b.command('start_task',{newTab:true},'b',{},meta);assert.notEqual(parallel.ok,false,parallel.error);assert.equal(parallel.task.status,'active');
  }finally{await b.close();}
});

test('current complete task can bind two pages and owns its popup without changing another queued task',async()=>{
  const f=browserFixture(),b=f.browser;
  try{
    const a=await b.command('start_task',{pageId:'first'},'a',{},meta);
    f.page('second');const bound=await b.command('bind_tab',{taskId:a.task.id,pageId:'second'},'a',{},meta);
    assert.notEqual(bound.ok,false,bound.error);
    const first=await b.command('inspect',{taskId:a.task.id,pageId:'first'},'a',{},meta);
    assert.notEqual(first.ok,false,first.error);
    const popup=f.page('popup');popup.opener=async()=>f.page('first');f.context.emit('page',popup);await tick();
    const task=f.state.task(a.task.id,'qa');assert.deepEqual(task.pageIds,['first','second','popup']);
    const queued=await b.command('start_task',{pageId:'second'},'b',{},meta);assert.equal(queued.queued,true);
    const popupRead=await b.command('inspect',{taskId:a.task.id,pageId:'popup'},'a',{},meta);
    assert.notEqual(popupRead.ok,false,popupRead.error);assert.equal(f.state.task(queued.taskId,'qa').status,'queued');
  }finally{await b.close();}
});

test('cancelling a command still queued behind its task never sends that action',async()=>{
  const f=browserFixture(),b=f.browser;
  try{
    const a=await b.command('start_task',{pageId:'first'},'a',{},meta),held=f.holdAction();
    const first=b.command('act',{taskId:a.task.id,observationId:a.observationId,action:'click',ref:'one'},'a',{}, {...meta,requestId:'first'});
    await tick();
    const second=b.command('act',{taskId:a.task.id,observationId:a.observationId,action:'click',ref:'one'},'a',{}, {...meta,requestId:'cancel-before-dispatch'});
    b.cancelRequest('cancel-before-dispatch');held.resolve();await first;
    assert.equal((await second).code,'REQUEST_CANCELLED');assert.equal(f.counts().actions,1);
    assert.equal(f.state.queue.current().id,a.task.id);
  }finally{await b.close();}
});

test('trusted wallet perform is atomic, guarded and never followed by a second DOM click',async()=>{
  let performed=0;
  const f=browserFixture({approval:true,policy:async()=>({decision:'auto',fingerprint:'synthetic-request',perform:async guards=>{
    guards.assertActive();assert(Number.isFinite(guards.deadlineAt));performed++;return {applied:true,requestId:'synthetic-request'};
  }})}),b=f.browser;
  try{
    const a=await b.command('start_task',{pageId:'first'},'a',{},meta);
    const result=await b.command('act',{taskId:a.task.id,observationId:a.observationId,action:'click',ref:'one'},'a',{},meta);
    assert.notEqual(result.ok,false,result.error);assert.equal(performed,1);assert.equal(f.counts().actions,0);
    assert.notEqual(result.connection.operationConfirmed,true);
  }finally{await b.close();}
});

test('local approval for one wallet request fingerprint cannot authorize a changed request',async()=>{
  let fingerprint='request-one';
  const f=browserFixture({approval:true,policy:async()=>({decision:'confirm',fingerprint,perform:async()=>{throw Error('Changed request must not be clicked');}})}),b=f.browser;
  try{
    const a=await b.command('start_task',{pageId:'first'},'a',{},meta),input={taskId:a.task.id,observationId:a.observationId,action:'click',ref:'one'};
    const first=await b.command('act',input,'a',{},meta);assert.equal(first.code,'AUTHORIZATION_REQUIRED');
    b.approve(first.details.approvalId);fingerprint='request-two';
    const second=await b.command('act',input,'a',{},meta);
    assert.equal(second.code,'AUTHORIZATION_REQUIRED');assert.notEqual(first.details.approvalId,second.details.approvalId);assert.equal(f.counts().actions,0);
  }finally{await b.close();}
});

test('local confirmation also uses the exact-request atomic performer and unknown wallets expose no reusable approval',async()=>{
  let performed=0;
  const fingerprint='known-request';
  const f=browserFixture({approval:true,policy:async()=>({decision:'confirm',fingerprint,perform:async guards=>{
    assert.equal(guards.confirmedFingerprint,fingerprint);guards.assertActive();performed++;return {applied:true};
  }})}),b=f.browser;
  try{
    const a=await b.command('start_task',{pageId:'first'},'a',{},meta),input={taskId:a.task.id,observationId:a.observationId,action:'click',ref:'one'};
    const first=await b.command('act',input,'a',{},meta);b.approve(first.details.approvalId);
    assert.notEqual((await b.command('act',input,'a',{},meta)).ok,false);assert.equal(performed,1);assert.equal(f.counts().actions,0);
  }finally{await b.close();}
  const unknown=browserFixture({approval:true,policy:async()=>({decision:'verify',reason:'Unknown request'})});
  try{
    const a=await unknown.browser.command('start_task',{pageId:'first'},'a',{},meta);
    const result=await unknown.browser.command('act',{taskId:a.task.id,observationId:a.observationId,action:'click',ref:'one'},'a',{},meta);
    assert.equal(result.code,'AUTHORIZATION_REQUIRED');assert.equal(result.details.approvalId,undefined);assert.equal(unknown.counts().actions,0);
  }finally{await unknown.browser.close();}
});
