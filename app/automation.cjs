const {id,plain,now,webUrl}=require('./core.cjs');
const {isRecoveryPage}=require('./credential-origins.cjs');
const {riskyElement}=require('./agent-policy.cjs');
const actions=new Set(['navigate','click','fill','secret','wait','read']);
function automationUrl(value){if(/^chrome-extension:\/\/[a-p]{32}\//.test(value)){const u=new URL(value);if(u.username||u.password)throw Error('扩展地址不正确');return u.href;}return webUrl(value,{empty:false});}
function normalizeRecipe(input){
 if(!plain(input.name,80))throw Error('请填写流程名称');if(!Array.isArray(input.steps)||!input.steps.length||input.steps.length>60)throw Error('每个流程需要 1–60 个步骤');
 const origins=[...new Set((input.origins||[]).map(v=>{if(/^chrome-extension:\/\/[a-p]{32}$/.test(v))return v;return new URL(webUrl(v,{empty:false})).origin;}))];if(!origins.length||origins.length>30)throw Error('请填写允许自动操作的网站来源');
 const steps=input.steps.map(s=>{if(!actions.has(s.action))throw Error('不支持的自动化动作');const step={action:s.action,selector:plain(s.selector,1000),value:String(s.value??'').slice(0,4000),label:plain(s.label,100)};if(s.action==='navigate'){step.value=automationUrl(step.value);const u=new URL(step.value);if(!origins.includes(u.protocol==='chrome-extension:'?u.protocol+'//'+u.host:u.origin))throw Error('打开的网址必须属于允许的网站');}else if(!step.selector)throw Error('操作步骤需要 CSS 选择器');if(s.action==='secret'&&!/^[a-zA-Z0-9_-]{1,80}$/.test(step.value))throw Error('凭据名称仅支持字母、数字、横线和下划线');return step;});
 return {id:input.id||id(),name:plain(input.name,80),kind:['metamask-unlock','unisat-unlock','quip-account-unlock'].includes(input.kind)?input.kind:'steps',origins,steps,enabled:input.enabled===true,allowWorkspace:input.allowWorkspace===true,ownerApproved:input.ownerApproved===true,updatedAt:now(),...(input.kind==='quip-account-unlock'?{binding:{...require('./quip-account-login.cjs').bindingOf(input.binding),secretName:String(input.binding?.secretName||'')},autoFill:input.autoFill===true}:{})};
}
function originAllowed(url,origins){try{const u=new URL(url);return origins.includes(u.protocol==='chrome-extension:'?u.protocol+'//'+u.host:u.origin);}catch{return false;}}
function redact(text,secrets){let result=String(text??'');for(const value of Object.values(secrets||{})){if(typeof value==='string'&&value)result=result.split(value).join('[凭据已隐藏]');}return result.slice(0,6000);}
async function runRecipe({recipe,browser,getSecrets,signal,onStep=()=>{},recoveryExport=false}){
 recipe=normalizeRecipe(recipe);if(!recipe.enabled)throw Error('请先启用这个流程');const secrets=getSecrets();const output=[];
 const operation=source=>browser.evaluate(recoveryExport?source:`(()=>{if((${isRecoveryPage.toString()})())throw Error('钱包恢复材料仅允许通过本机加密导出界面操作');return ${source}})()`);
 function assertAllowed(){if(signal?.aborted)throw Error('流程已停止');if(!originAllowed(browser.currentUrl(),recipe.origins))throw Error('当前页面不在流程允许的网站范围内，已停止');}
 for(let index=0;index<recipe.steps.length;index++){
  const step=recipe.steps[index];if(signal?.aborted)throw Error('流程已停止');onStep({index:index+1,total:recipe.steps.length,label:step.label||({navigate:'打开网页',click:'点击',fill:'填写',secret:'填写加密凭据',wait:'等待元素',read:'读取文字'}[step.action])});
  if(step.action==='navigate'){await browser.navigate(step.value);assertAllowed();continue;}
  assertAllowed();if(!recoveryExport&&await browser.evaluate(`(${isRecoveryPage.toString()})()`))throw Error('钱包恢复材料仅允许通过本机加密导出界面操作');const deadline=Date.now()+15000;let exists=false;while(Date.now()<deadline){assertAllowed();exists=await operation(`(()=>{const e=document.querySelector(${JSON.stringify(step.selector)});return !!e&&!!(e.getClientRects().length)})()`);if(exists)break;await new Promise(r=>setTimeout(r,150));}if(!exists)throw Error('第 '+(index+1)+' 步未找到可见元素');assertAllowed();
  if(step.action==='wait')continue;
  if(step.action==='click'){
   // The saved recipe's owner approval does not approve future wallet spending.
   const extensionPage=/^chrome-extension:\/\//.test(browser.currentUrl());
   const result=await operation(`(()=>{const e=document.querySelector(${JSON.stringify(step.selector)});if(!e)throw Error('Element unavailable');const risk=(${riskyElement.toString()})(e);if(risk&&${extensionPage&&!recoveryExport})return {walletApproval:true,name:(e.getAttribute('aria-label')||e.innerText||e.textContent||'').replace(/\\s+/g,' ').trim()};if(risk&&!${recoveryExport===true})return {sensitiveAction:true};e.click();return {clicked:true}})()`);
   if(result?.walletApproval){
    assertAllowed();const policy=await browser.evaluateWalletPolicy?.({action:{action:'click',selector:step.selector},approval:{name:result.name},observation:null});
    if(policy?.decision!=='auto'||typeof policy.perform!=='function')throw Object.assign(Error(policy?.reason||'钱包请求需要本人核对，流程未点击确认'),{code:'AUTHORIZATION_REQUIRED',walletPolicy:policy?.decision||'verify'});
    assertAllowed();const receipt=await policy.perform({signal,deadlineAt:Date.now()+10000,assertActive:assertAllowed});
    if(receipt?.applied!==true)throw Object.assign(Error('钱包确认结果未知，请读取钱包状态后再继续'),{code:'ACTION_RESULT_UNKNOWN'});
   }
   if(result?.sensitiveAction)throw Object.assign(Error('此流程涉及资金或敏感凭据，须通过专用流程核验；没有执行该动作'),{code:'AUTHORIZATION_REQUIRED'});
  }
  if(step.action==='fill'||step.action==='secret'){
   const value=step.action==='secret'?secrets[step.value]:step.value;if(typeof value!=='string')throw Error('缺少凭据：'+step.value);
   const secretOrigins=step.action==='secret'?(browser.secretOrigins?.(step.value)??null):null;
   await operation(`(()=>{const e=document.querySelector(${JSON.stringify(step.selector)});if(!e||!['INPUT','TEXTAREA'].includes(e.tagName))throw Error('Only form inputs are supported');if(${JSON.stringify(step.action)}==='fill'&&(e.type==='password'||/private|mnemonic|seed|助记|私钥/i.test(e.name+' '+e.id+' '+e.placeholder)))throw Error('敏感字段只能使用本机加密凭据');const origins=${JSON.stringify(secretOrigins)},origin=location.protocol==='chrome-extension:'?location.protocol+'//'+location.host:location.origin;if(origins&&!origins.includes(origin))throw Error('钱包解锁密码只能填写到本机对应的钱包扩展');const setter=Object.getOwnPropertyDescriptor(e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set;setter.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));return true})()`);
  }
  if(step.action==='read'){const value=await operation(`(()=>{if((${isRecoveryPage.toString()})())throw Error('钱包恢复材料只允许通过本机加密导出界面处理');const e=document.querySelector(${JSON.stringify(step.selector)});return e?.innerText||''})()`);output.push({label:step.label||'页面文字',text:redact(value,secrets)});}
 }
 return {ok:true,steps:recipe.steps.length,output,completedAt:now()};
}
// Public inventory must identify the executor without exposing form values or
// credentials. In particular, a flow's display name does not prove it is the
// built-in wallet-unlock flow rather than a user-authored sequence of clicks.
function recipeSummary(recipe){
 const r=recipe||{},kind=['metamask-unlock','unisat-unlock','quip-account-unlock'].includes(r.kind)?r.kind:'steps';
 const origins=(Array.isArray(r.origins)?r.origins:[]).flatMap(value=>{
  if(typeof value!=='string')return [];
  if(/^chrome-extension:\/\/[a-p]{32}$/.test(value))return [value];
  try{const u=new URL(value);return ['http:','https:'].includes(u.protocol)&&!u.username&&!u.password&&u.origin===value?[u.origin]:[];}catch{return [];}
 });
 const result={id:r.id,name:r.name,enabled:r.enabled===true,allowWorkspace:r.allowWorkspace===true,kind,origins,originsComplete:origins.length===(Array.isArray(r.origins)?r.origins.length:0)&&origins.length>0};
 if(kind==='metamask-unlock')result.execution={source:'built-in',scope:'wallet-unlock-only',module:'metamask-unlock.cjs',actions:['open-installed-wallet-home','fill-local-wallet-credential','click-unlock','verify-unlocked'],confirmsWalletRequests:false};
 else result.execution={source:kind==='steps'?'saved-steps':'built-in',scope:kind,actions:(Array.isArray(r.steps)?r.steps:[]).map(s=>actions.has(s?.action)?s.action:'unknown')};
 return result;
}
module.exports={normalizeRecipe,originAllowed,runRecipe,redact,recipeSummary};
