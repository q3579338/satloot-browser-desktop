const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
const {id,checkId}=require('../app/core.cjs'),rpc=require('../app/agent-rpc.cjs'),{METHODS,assertMode}=require('../app/agent-protocol.cjs');
const {ownerProject}=require('../app/agent-owner.cjs');
const {handoffId:checkHandoffId,validateMetadata}=require('../app/workspace-task-tools.cjs');
const walletIdentityControl=require('../app/wallet-identity-control.cjs');
const {createRequestContext}=require('../app/request-context.cjs'),{errorResult}=require('../app/error-protocol.cjs');
const root=path.resolve(__dirname,'..'),portableRoot=fs.existsSync(path.resolve(root,'../..','SATLOOT Browser.exe'))?path.resolve(root,'../..'):root;
const qa=false,dataRoot=qa?path.resolve(process.env.SATLOOT_BROWSER_TEST_ROOT||''):path.join(portableRoot,'data');
if(qa&&(!dataRoot.startsWith(path.join(root,'evidence','test-data')+path.sep)||!fs.existsSync(path.join(dataRoot,'.satloot-test'))))throw Error('测试数据目录无效');
const cliStart=performance.now();let callMethod='',controlRoundTrips=0;const args=process.argv.slice(2),command=args[0]||'list',value=name=>{const i=args.indexOf(name);return i<0?undefined:args[i+1];};
const ownerScope=args.includes('--owner'),scope=ownerScope?'owner':'workspace',controlEndpoint=()=>rpc.endpointFile(dataRoot,scope);
async function stdin(){let text='';for await(const b of process.stdin){text+=b;if(Buffer.byteLength(text)>60000)throw Error('请求过大');}return text.trim()?JSON.parse(text):{};}
function inventory(data){return {profiles:data.profiles.map(p=>{let tasks=[];try{tasks=JSON.parse(fs.readFileSync(path.join(dataRoot,'profiles',p.id,'.ai-index.json'),'utf8')).tasks;}catch{}return {id:p.id,name:p.name,mainWallet:require('../app/wallet-identity.cjs').identityFromData(data,p.id),template:p.template||'general',projectId:p.projectId,projectIds:p.projectIds||[p.projectId],tasks,recipes:(data.recipes?.[p.id]||[]).map(require('../app/automation.cjs').recipeSummary)};}),projects:[...new Set(data.profiles.flatMap(p=>p.projectIds||[p.projectId]))].filter(Boolean)};}
function start(){
 // Transport setup, retries and old task recovery must never reopen a manager
 // the user closed. Only the explicit open_profile command can launch it.
 if(command!=='open')throw Object.assign(Error('SATLOOT 未运行；工具连接检查不会自动打开程序。需要打开时请明确调用打开环境。'),{code:'MANAGER_NOT_RUNNING',beforeSend:true});
 let executable=path.join(portableRoot,'SATLOOT Browser.exe'),launchArgs=['--background'];if(!fs.existsSync(executable)){executable=require('electron');launchArgs=[root,...launchArgs];}const child=spawn(executable,launchArgs,{cwd:root,detached:true,windowsHide:true,stdio:'ignore',env:{...process.env,ELECTRON_RUN_AS_NODE:undefined}});child.on('error',()=>{});child.unref();
}
function timedJob(job,timeout){return {...job,requestId:job.id,deadlineAt:Date.now()+timeout};}
function assertLive(job,stage){
 if(Date.now()<job.deadlineAt)return;
 const context=createRequestContext({requestId:job.requestId,deadlineAt:job.deadlineAt});
 try{context.throwIfCancelled(stage);}finally{context.dispose();}
}
// Only an unavailable endpoint before any write may start the manager once.
// Timeouts, cancellation, protocol mismatches and uncertain writes never retry.
const canStartManager=error=>error.beforeSend===true&&error.code==='CONNECTION_FAILED';
async function workspaceTask(){
 if(!ownerScope||args.includes('--project')||args.includes('--profile')||args.includes('--handoff'))throw Object.assign(Error('交接任务记录仅允许通过本机所有者通道访问'),{code:'OWNER_REQUIRED'});
 const payload=await stdin(),input=validateMetadata(payload.method,payload.input);callMethod=payload.method==='promptSitePassword'?'sitePassword.prompt':'workspace.handoff.'+payload.method;
 const job=timedJob({id:id(),action:'workspace-task',method:payload.method,input,createdAt:new Date().toISOString()},65000),invoke=()=>{assertLive(job,'cli-before-send');return rpc.request(dataRoot,job,{scope:'owner',timeout:65000,requestId:job.requestId,deadlineAt:job.deadlineAt}).then(r=>{controlRoundTrips++;return r;});};
 // Inventory observes only the already connected manager's cache. Even a stale
 // endpoint never starts a process or falls back to reading encrypted data.
 if(['inventory','listProgress','recordProgress','openProgressConversation','prepare','promptSitePassword'].includes(payload.method)){
  if(!fs.existsSync(controlEndpoint()))throw Object.assign(Error('请先打开 SATLOOT 管理界面；摘要查询不会启动程序或同步工作台'),{code:'CONNECTION_FAILED'});
  return invoke();
 }
 let previousEndpoint='';if(fs.existsSync(controlEndpoint())){previousEndpoint=fs.readFileSync(controlEndpoint(),'utf8');try{return await invoke();}catch(error){if(!canStartManager(error))throw error;}}
 // Metadata may start only the existing background manager; no profile is opened.
 assertLive(job,'cli-before-manager-start');start();const end=Math.min(Date.now()+30000,job.deadlineAt);while(Date.now()<end){if(fs.existsSync(controlEndpoint())&&fs.readFileSync(controlEndpoint(),'utf8')!==previousEndpoint)return invoke();await new Promise(resolve=>setTimeout(resolve,100));}
 assertLive(job,'cli-manager-ready');
 throw Object.assign(Error('本机工作台控制连接未能启动'),{code:'CONNECTION_FAILED'});
}
async function walletIdentity(){
 const profileId=walletIdentityControl.parseArguments(args),request=walletIdentityControl.validateRequest(profileId,await stdin());
 callMethod='wallet.identity.'+request.method;
 if(!fs.existsSync(rpc.endpointFile(dataRoot,'owner')))throw Object.assign(Error('请先打开 SATLOOT 管理界面；钱包登记不会自动启动或切换环境'),{code:'CONNECTION_FAILED'});
 const job=timedJob({id:id(),action:'wallet-identity',...request,createdAt:new Date().toISOString()},65000);
 controlRoundTrips++;
 // No fallback or automatic retry: persistence belongs only to the connected
 // manager, and an uncertain write result must be checked with get.
 assertLive(job,'cli-before-wallet-metadata');
 return rpc.request(dataRoot,job,{scope:'owner',timeout:65000,requestId:job.requestId,deadlineAt:job.deadlineAt});
}
async function main(){
 if(command==='x-panel'){
  if(!ownerScope||args.length!==6||args[1]!=='--owner'||args[2]!=='--profile'||args[4]!=='--method'||!['install','status'].includes(args[5]))throw Object.assign(Error('使用 x-panel --owner --profile <UUID> --method install|status'),{code:'INVALID_ARGUMENT'});
  const profileId=checkId(args[3]),method=args[5];
  if(!fs.existsSync(controlEndpoint()))throw Object.assign(Error('请先打开 SATLOOT 管理器'),{code:'CONNECTION_FAILED'});
  const job=timedJob({id:id(),action:'x-panel',profileId,method,mode:method==='status'?'readOnly':'workspaceWrite',createdAt:new Date().toISOString()},65000);controlRoundTrips++;
  return rpc.request(dataRoot,job,{scope:'owner',timeout:65000,requestId:job.requestId,deadlineAt:job.deadlineAt});
 }
 if(command==='manual-login'){
  if(!ownerScope||args.includes('--project')||args.includes('--handoff'))throw Object.assign(Error('真正手动登录仅允许本机所有者指定环境'),{code:'OWNER_REQUIRED'});
  if(args.includes('--read-only'))throw Object.assign(Error('只读请求不能启动或切换环境'),{code:'READ_ONLY'});
  if(args.length!==4||args.filter(a=>a==='--owner').length!==1||args.filter(a=>a==='--profile').length!==1)throw Object.assign(Error('请使用 manual-login --owner --profile <环境 UUID>，不接受其他选项'),{code:'INVALID_ARGUMENT'});
  const profileId=checkId(value('--profile')),payload=await stdin();
  if(!payload||typeof payload!=='object'||Array.isArray(payload)||Object.keys(payload).some(key=>key!=='mode'))throw Object.assign(Error('手动登录请求只接受可选 mode，不接受强制或项目参数'),{code:'INVALID_ARGUMENT'});
  if(payload.mode==='readOnly')throw Object.assign(Error('只读请求不能启动或切换环境'),{code:'READ_ONLY'});
  if(payload.mode!==undefined&&payload.mode!=='workspaceWrite')throw Object.assign(Error('手动登录请求模式不正确'),{code:'INVALID_ARGUMENT'});
  if(!fs.existsSync(controlEndpoint()))throw Object.assign(Error('请先打开 SATLOOT 管理器；本次请求不会自动启动程序'),{code:'CONNECTION_FAILED'});
  callMethod='manual-login';
  const job=timedJob({id:id(),action:'manual-login',profileId,mode:'workspaceWrite',createdAt:new Date().toISOString()},65000);
  assertLive(job,'cli-before-manual-login');controlRoundTrips++;
  return rpc.request(dataRoot,job,{scope:'owner',timeout:65000,requestId:job.requestId,deadlineAt:job.deadlineAt});
 }
 if(command==='connection-ready'){
  const probe=()=>new Promise((resolve,reject)=>{let endpoint;try{endpoint=JSON.parse(fs.readFileSync(controlEndpoint(),'utf8'));}catch{return reject(Error('unavailable'));}const socket=require('node:net').createConnection(endpoint.pipe);socket.once('connect',()=>{socket.destroy();resolve({ok:true});});socket.once('error',()=>reject(Error('unavailable')));});
  try{return await probe();}catch{}
  throw Object.assign(Error('SATLOOT 未运行；连接检查不会自动打开程序'),{code:'MANAGER_NOT_RUNNING',beforeSend:true});
 }
 if(command==='control-context'){
  if(!ownerScope||args.includes('--profile')||args.includes('--project')||args.includes('--handoff'))throw Object.assign(Error('当前环境仅允许本机所有者通道读取'),{code:'OWNER_REQUIRED'});
  if(!fs.existsSync(controlEndpoint()))throw Object.assign(Error('请先打开 SATLOOT 并选择当前环境；本次查询不会启动浏览器'),{code:'CONNECTION_FAILED'});
  const job=timedJob({id:id(),action:'control-context',createdAt:new Date().toISOString()},65000);controlRoundTrips++;
  return rpc.request(dataRoot,job,{scope:'owner',timeout:65000,requestId:job.requestId,deadlineAt:job.deadlineAt});
 }
 if(command==='wallet-identity')return walletIdentity();
 if(command==='workspace-task')return workspaceTask();
 if(!fs.existsSync(path.join(dataRoot,'library.json')))return {ok:true,profiles:[],projects:[],message:'请先创建 SATLOOT 浏览器环境'};
 const data=JSON.parse(fs.readFileSync(path.join(dataRoot,'library.json'),'utf8'));if(command==='list'){const result=inventory(data);if(ownerScope&&fs.existsSync(controlEndpoint())){try{const job=timedJob({id:id(),action:'control-context',createdAt:new Date().toISOString()},5000);controlRoundTrips++;const context=await rpc.request(dataRoot,job,{scope:'owner',timeout:5000,requestId:job.requestId,deadlineAt:job.deadlineAt});if(context.ok)result.controlContext=context;}catch{result.controlContext={available:false};}}return result;}
 if(!['open','run','stop','agent'].includes(command)||!value('--profile')||(!ownerScope&&!value('--project')))throw Error('请指定环境，以及 --owner 或已绑定项目');
 if(ownerScope&&args.includes('--project'))throw Error('本机所有者与项目模式不能混用');
 const profileId=checkId(value('--profile')),projectId=ownerScope?ownerProject(profileId):value('--project'),p=data.profiles.find(p=>p.id===profileId);if(!p||(!ownerScope&&(!(p.projectIds||[p.projectId]).includes(projectId)||!projectId)))throw Object.assign(Error('项目绑定不匹配'),{code:'PROJECT_SCOPE'});
 const recipeId=value('--recipe')?checkId(value('--recipe')):null;if(['run','stop'].includes(command)&&!(data.recipes?.[profileId]||[]).some(r=>r.id===recipeId&&r.enabled&&r.allowWorkspace))throw Error('流程不存在、未启用或未允许调用');
 const payload=command==='agent'||['run','stop'].includes(command)&&args.includes('--internal-input')?await stdin():{},mode=payload.mode==='readOnly'?'readOnly':'workspaceWrite';
 if(command==='agent'){callMethod=payload.method;if(!METHODS.includes(payload.method)||!/^[\w-]{1,100}$/.test(payload.owner||''))throw Error('浏览器工具参数不正确');assertMode(payload.method,payload.input,mode);}
 const handoffId=args.includes('--handoff')?checkHandoffId(value('--handoff')):undefined;
 const useCurrentEnvironment=args.includes('--current');
 if(useCurrentEnvironment&&(!ownerScope||handoffId||command!=='agent'||payload.method!=='start_task'))throw Object.assign(Error('默认当前环境只适用于本机新任务'),{code:'PROJECT_SCOPE'});
 const timeout=command==='run'?190000:65000,job=timedJob({id:id(),action:command,profileId,projectId,recipeId,...(useCurrentEnvironment?{useCurrentEnvironment:true}:{}),...(handoffId?{handoffId}:{}),...(command==='agent'?{method:payload.method,input:payload.input,owner:payload.owner,mode}:{}),...(['run','stop'].includes(command)?{owner:payload.owner,clientJobId:payload.clientJobId}:{}),createdAt:new Date().toISOString()},timeout);
 const invoke=()=>{assertLive(job,'cli-before-send');return rpc.request(dataRoot,job,{scope,timeout,requestId:job.requestId,deadlineAt:job.deadlineAt,ownerSession:payload.__ownerSession}).then(r=>{controlRoundTrips++;return r;});};
 let previousEndpoint='';if(fs.existsSync(controlEndpoint())){previousEndpoint=fs.readFileSync(controlEndpoint(),'utf8');try{return await invoke();}catch(e){if(!canStartManager(e)||mode==='readOnly')throw e;}}
 if(!handoffId&&command==='agent'&&payload.method==='tasks')return {ok:true,tasks:inventory(data).profiles.find(x=>x.id===profileId).tasks.filter(t=>t.projectId===projectId),connection:{browserConnected:false,pageOpened:false,login:'unknown',operationConfirmed:false}};
 if(mode==='readOnly'||useCurrentEnvironment)throw Object.assign(Error('本机浏览器未连接；请打开 SATLOOT 并重新选择当前环境'),{code:'CONNECTION_FAILED'});
 assertLive(job,'cli-before-manager-start');start();const end=Math.min(Date.now()+30000,job.deadlineAt);while(Date.now()<end){if(fs.existsSync(controlEndpoint())&&fs.readFileSync(controlEndpoint(),'utf8')!==previousEndpoint)return invoke();await new Promise(r=>setTimeout(r,100));}
 assertLive(job,'cli-manager-ready');
 throw Object.assign(Error('本机浏览器控制连接未能启动'),{code:'CONNECTION_FAILED'});
}
function auditCall(r){try{require('../app/agent-telemetry.cjs').record(dataRoot,{callId:value('--tool-call-id'),tool:value('--tool-call')||(command==='list'?'list_profiles':command),method:callMethod||command,profileId:value('--profile'),projectId:value('--metric-project')||value('--project'),ok:r.ok!==false,code:r.code,elapsedMs:performance.now()-cliStart,controlRoundTrips,retries:r.timing?.retries,needsUser:r.needsUser});}catch{}}
function runCli(){return main().then(r=>{auditCall(r);if(r.ok===false)process.exitCode=1;console.log(JSON.stringify(r));}).catch(e=>{const r=errorResult(e,null,{fallbackCode:'INVALID_ARGUMENT'});auditCall(r);console.log(JSON.stringify(r));process.exitCode=1;});}
if(require.main===module)runCli();
module.exports={main,inventory,runCli};
