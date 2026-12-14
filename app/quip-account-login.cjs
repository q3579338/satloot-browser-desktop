'use strict';
const crypto=require('node:crypto');
const ORIGIN='https://account.quip.network';
const fail=(message,code='SITE_LOGIN_INVALID')=>Object.assign(Error(message),{code});
function bindingOf(value){
 if(!value||value.origin!==ORIGIN||!/^\/accounts\/[a-zA-Z0-9._:-]{1,240}$/.test(value.path)||!/^0x[a-fA-F0-9]{40}$/.test(value.account)||!/^0x[a-fA-F0-9]{40}$/.test(value.owner))throw fail('未识别到受支持的 QUIP 原账户');
 return {origin:ORIGIN,path:value.path,account:value.account.toLowerCase(),owner:value.owner.toLowerCase(),autoSubmit:value.autoSubmit===true};
}
function sameBinding(a,b){return !!a&&!!b&&['origin','path','account','owner'].every(k=>a[k]===b[k]);}
// Runs in the browser's isolated world. Normal calls expose public addresses and
// booleans only. capture=true is reserved to the authenticated local save UI.
function quipForm(capture=false,submitTarget=null){
 if(location.origin!=='https://account.quip.network'||!/^\/accounts\/[a-zA-Z0-9._:-]{1,240}$/.test(location.pathname))return {supported:false};
 const visible=e=>!!e&&e.isConnected&&e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden'&&getComputedStyle(e).display!=='none'&&!e.closest('[inert]');
 const text=e=>String(e?.innerText||e?.textContent||'').replace(/\s+/g,' ').trim();
 const label=e=>[e.getAttribute('aria-label'),e.id,e.name,e.placeholder,...Array.from(e.labels||[]).map(l=>l.textContent),e.previousElementSibling?.textContent,e.parentElement?.querySelector('label')?.textContent].filter(Boolean).join(' ');
 let fields=[...document.querySelectorAll('input')].filter(e=>visible(e)&&!e.readOnly&&!e.disabled&&(/passphrase/i.test(label(e))||e.type==='password'));const named=fields.filter(e=>e.id==='passphrase');if(named.length===1)fields=named;
 if(fields.length!==1)return {supported:true,needsPassword:false,diagnostic:{stage:'password_control_count',count:fields.length},unlocked:[...document.querySelectorAll('button,a')].some(e=>visible(e)&&/^(Lock Account|Close Account)$/i.test(e.textContent.trim()))};
 const input=fields[0];let scope=input.parentElement;
 while(scope&&scope!==document.body&&!/Open Quip Account/i.test(text(scope)))scope=scope.parentElement;
 if(!scope||scope===document.body||!/ENTER QUIP ACCOUNT PASSPHRASE/i.test(text(scope)))return {supported:false,diagnostic:{stage:'account_modal_labels'}};
 const addresses=[...scope.querySelectorAll('input')].filter(e=>visible(e)&&e!==input&&/^0x[a-fA-F0-9]{40}$/.test(e.value));
 const content=text(scope),ownerSection=/OWNER WALLET\s+([\s\S]*?)\s*ACCOUNT ADDRESS/i.exec(content),accountSection=/ACCOUNT ADDRESS\s+([\s\S]*?)\s*ENTER QUIP ACCOUNT PASSPHRASE/i.exec(content);
 const publicAddresses=s=>[...new Set((s||'').match(/0x[a-fA-F0-9]{40}(?![a-fA-F0-9])/g)||[])].map(s=>s.toLowerCase());
 const owners=publicAddresses(ownerSection?.[1]),accounts=publicAddresses(accountSection?.[1]);let ownerValue,accountValue;
 if(addresses.length===2){const owner=addresses.find(e=>/OWNER WALLET/i.test(label(e)))||addresses[0],account=addresses.find(e=>/ACCOUNT ADDRESS/i.test(label(e)))||addresses[1];ownerValue=owner.value.toLowerCase();accountValue=account.value.toLowerCase();if(owners.some(v=>v!==ownerValue)||accounts.some(v=>v!==accountValue))return {supported:false,diagnostic:{stage:'conflicting_public_addresses'}};}
 else if(addresses.length===0&&owners.length===1&&accounts.length===1){ownerValue=owners[0];accountValue=accounts[0];}
 else return {supported:false,diagnostic:{stage:'public_address_sections',addressInputCount:addresses.length,ownerCount:owners.length,accountCount:accounts.length}};
 const submits=[...scope.querySelectorAll('button,input[type=submit]')].filter(e=>visible(e)&&/^(Open Account|打开账户)$/i.test((e.textContent||e.value||'').trim())),submit=submits.length===1?submits[0]:null;
 const error=[...scope.querySelectorAll('[role=alert],.error')].some(e=>visible(e)&&/incorrect|invalid|wrong|错误|不正确/i.test(e.textContent||''));
 const rect=input.getBoundingClientRect(),cx=rect.x+rect.width/2,cy=rect.y+rect.height/2;
 const result={supported:true,needsPassword:true,origin:location.origin,path:location.pathname,owner:ownerValue,account:accountValue,hasValue:!!input.value,canSubmit:!!submit&&!submit.disabled,rejected:error,inputPoint:{x:cx,y:cy},inputUnobscured:document.elementFromPoint(cx,cy)===input,pageVisible:document.visibilityState==='visible'};
 if(submitTarget){
  // This exception recognises the existing account's local unlock form. It
  // never permits an unrelated submit, another origin, or transaction fields.
  const form=submitTarget.form;
  const controls=[...new Set([...scope.querySelectorAll('input,textarea,select,[contenteditable=true]'),...Array.from(form?.elements||[]).filter(e=>['INPUT','TEXTAREA','SELECT'].includes(e.tagName))])];
  // QUIP's real password-manager identity input is intentionally hidden. It
  // contains the same public account address, not a secret or funding field.
  const hiddenIdentity=e=>e.tagName==='INPUT'&&e.type==='text'&&e.readOnly&&e.id==='username'&&e.name==='username'&&e.autocomplete==='username'&&e.getAttribute('aria-hidden')==='true'&&e.tabIndex===-1&&e.form===form&&form?.id==='unlock-quip-account-form'&&e.value.toLowerCase()===accountValue;
  const loginOnly=controls.filter(hiddenIdentity).length<=1&&controls.every(e=>e===input||hiddenIdentity(e)||(e.tagName==='INPUT'&&e.type==='text'&&visible(e)&&e.readOnly&&/^0x[a-fA-F0-9]{40}$/.test(e.value)&&[ownerValue,accountValue].includes(e.value.toLowerCase())));
  let localAction=true;
  try{for(const action of [form?.getAttribute('action'),submitTarget.getAttribute('formaction')].filter(Boolean)){const destination=new URL(action,location.href);if(destination.origin!==location.origin||destination.pathname!==location.pathname||destination.search!==location.search||destination.username||destination.password)localAction=false;}}catch{localAction=false;}
  const target=submitTarget.getAttribute('formtarget')||form?.getAttribute('target')||'';
  result.submitTargetMatches=submit===submitTarget&&input.form===form&&loginOnly&&localAction&&(!target||target==='_self')&&!/confirm|approve|transfer|transaction|signature|purchase/i.test(submitTarget.getAttribute('data-testid')||'');
 }
 if(capture){if(!input.value||input.value.length>10000)throw Error('请先用 Chrome 已保存的密码填入当前口令框，再保存');(window.__satlootCredentialFields||=new WeakSet()).add(input);result.secretValue=input.value;}
 return result;
}
// Called only in the same isolated DOM world as quipForm. Returns a public
// identity key, never a credential, and must be recomputed before each click.
function quipAccountLoginTarget(e){
 if(!e||!['BUTTON','INPUT'].includes(e.tagName)||!/^(Open Account|打开账户)$/i.test((e.textContent||e.value||'').trim()))return null;
 if(location.origin!=='https://account.quip.network'||!/^\/accounts\/[a-fA-F0-9]{64}:v\d+\.\d+$/.test(location.pathname))return null;
 const info=quipForm(false,e);
 if(!info.supported||!info.needsPassword||!info.hasValue||!info.canSubmit||info.rejected||!info.submitTargetMatches)return null;
 return [info.origin,info.path,info.owner,info.account].join('|');
}
function quipApply(binding,secret,submit,attemptKey){
 const info=quipForm(false);if(!info.supported||!info.needsPassword||!['origin','path','account','owner'].every(k=>info[k]===binding[k]))throw Error('当前账户或网页已变化，凭据未填写');
 const visible=e=>!!e&&e.isConnected&&e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden'&&getComputedStyle(e).display!=='none'&&!e.closest('[inert]');
 const label=e=>[e.getAttribute('aria-label'),e.id,e.name,e.placeholder,...Array.from(e.labels||[]).map(l=>l.textContent),e.previousElementSibling?.textContent,e.parentElement?.querySelector('label')?.textContent].filter(Boolean).join(' ');
 const fields=[...document.querySelectorAll('input')].filter(e=>visible(e)&&!e.readOnly&&!e.disabled&&(/passphrase/i.test(label(e))||e.type==='password')),input=fields.find(e=>e.id==='passphrase')||fields[0];
 if(input.value&&input.value!==secret)throw Error('口令框有其他输入，已停止自动填写，保留你的输入');
 if(!submit){(window.__satlootCredentialFields||=new WeakSet()).add(input);input.type='password';const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;setter.call(input,secret);input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));return {filled:true};}
 let scope=input.parentElement;while(scope&&scope!==document.body&&!/Open Quip Account/i.test(scope.textContent||''))scope=scope.parentElement;
 const button=scope&&[...scope.querySelectorAll('button,input[type=submit]')].find(e=>visible(e)&&/^(Open Account|打开账户)$/i.test((e.textContent||e.value||'').trim()));
 if(!button||button.disabled)throw Error('打开账户按钮未就绪，未点击');const seen=window.__satlootQuipLoginSubmissions||=(new Set());if(seen.has(attemptKey))return {alreadySubmitted:true};seen.add(attemptKey);button.click();return {submitted:true};
}
const probeExpression=capture=>`(${quipForm.toString()})(${capture===true})`;
async function unlockQuipAccount({recipe,browser,secrets,signal,onProgress=()=>{}}){
 const binding=bindingOf(recipe.binding),name=recipe.binding.secretName;
 if(recipe.ownerApproved!==true||!/^site-quip-[a-f0-9]{16}$/.test(name)||typeof secrets[name]!=='string'||!secrets[name])throw fail('缺少经本人保存的账户口令','CREDENTIAL_REQUIRED');
 const state=async()=>{if(signal?.aborted)throw fail('自动填写已停止','TASK_CANCELLED');return browser.evaluate(probeExpression(false));};
 const initial=await state();if(!initial.supported)throw fail('当前网页不是已绑定的 QUIP 账户页','CREDENTIAL_SCOPE');if(!initial.needsPassword)return {ok:true,filled:false,submitted:false,unlocked:initial.unlocked===true,output:[{label:'QUIP',text:initial.unlocked?'账户已打开，无需重复输入':'当前没有账户口令框，没有执行登录'}]};
 if(!sameBinding(binding,bindingOf(initial)))throw fail('当前账户与已保存口令不匹配，未填写','CREDENTIAL_SCOPE');
 onProgress({index:1,total:2,label:'正在使用该账户的本机加密口令'});
 const apply=submit=>browser.evaluate(`(()=>{const quipForm=${quipForm.toString()};return (${quipApply.toString()})(${JSON.stringify(binding)},${JSON.stringify(secrets[name])},${submit},${JSON.stringify(recipe.id+'|'+recipe.updatedAt)});})()`);
 await apply(false);
 if(!binding.autoSubmit)return {ok:true,filled:true,submitted:false,output:[{label:'QUIP',text:'账户口令已自动填写，等待点击 Open Account'}]};
 const deadline=Date.now()+5000;let current;
 while(Date.now()<deadline){current=await state();if(current.rejected)throw fail('网站拒绝了账户口令，请在本机更新；没有自动重试','SITE_LOGIN_REJECTED');if(current.needsPassword&&current.canSubmit)break;await new Promise(r=>setTimeout(r,120));}
 if(!current?.canSubmit)throw fail('账户口令已填写，按钮尚未就绪；未重复提交','SITE_LOGIN_NOT_READY');
 onProgress({index:2,total:2,label:'正在打开当前 QUIP 账户'});const receipt=await apply(true);if(receipt.alreadySubmitted)return {ok:true,filled:true,submitted:false,alreadySubmitted:true,output:[{label:'QUIP',text:'本页已提交过账户口令，没有重复点击；请核对网站实际结果'}]};
 return {ok:true,filled:true,submitted:true,unlocked:false,output:[{label:'QUIP',text:'已填写并提交当前账户口令，登录结果以网站实际页面为准'}]};
}
function makeRecipe(candidate,autoSubmit){
 const binding={...bindingOf(candidate),autoSubmit:autoSubmit===true};binding.secretName='site-quip-'+crypto.createHash('sha256').update(JSON.stringify([binding.origin,binding.path,binding.account,binding.owner])).digest('hex').slice(0,16);
 return {id:crypto.randomUUID(),name:'QUIP 账户自动填写 · '+binding.account.slice(-6),kind:'quip-account-unlock',binding,autoFill:true,origins:[ORIGIN],steps:[{action:'wait',selector:'body',value:'',label:'核对原账户并填写口令'}],enabled:true,allowWorkspace:true,ownerApproved:true,updatedAt:new Date().toISOString()};
}
function createSiteLoginManager({vault,seal,unseal,getRecord,read,view,changed=()=>{},configure=()=>{}}){
 const pending=new Map();
 function ready(id){vault.get(id);const r=getRecord(id);if(!r||r.role!=='ai')throw fail('请先在此环境连接 AI；保存不会自动重启或接管浏览器','BACKGROUND_HANDOFF_REQUIRED');return r;}
 async function preview({profileId,pageId}){ready(profileId);const candidate=await read(profileId,()=>view(profileId,'siteLogin.probe',{pageId}));bindingOf(candidate);if(!candidate.needsPassword)throw fail('请先打开 QUIP 的账户口令窗口');for(const [key,t] of pending)if(t.until<Date.now()||t.profileId===profileId)pending.delete(key);while(pending.size>=30)pending.delete(pending.keys().next().value);const token=crypto.randomUUID();pending.set(token,{profileId,pageId,candidate,until:Date.now()+120000});return {ok:true,token,binding:bindingOf(candidate),hasValue:candidate.hasValue};}
 async function capture({profileId,token,autoSubmit=false}){
  const ticket=pending.get(token);pending.delete(token);if(!ticket||ticket.profileId!==profileId||ticket.until<Date.now())throw fail('本次保存已过期，请重新查看当前账户');ready(profileId);
  const captured=await read(profileId,()=>view(profileId,'siteLogin.capture',{pageId:ticket.pageId,binding:bindingOf(ticket.candidate)}));
  const value=captured?.secretValue;if(!sameBinding(bindingOf(ticket.candidate),bindingOf(captured))||typeof value!=='string'||!value||value.length>10000)throw fail('账户已变化或口令尚未填写，未保存');
  const recipe=makeRecipe(captured,autoSubmit),oldSecrets=vault.data.automationSecrets,oldRecipes=vault.data.recipes,entries=oldSecrets?.[profileId]?unseal(oldSecrets[profileId]):{};
  entries[recipe.binding.secretName]=value;const recipes=oldRecipes?.[profileId]||[],previous=recipes.find(r=>r.kind==='quip-account-unlock'&&sameBinding(r.binding,recipe.binding));if(previous)recipe.id=previous.id;
  vault.data.automationSecrets={...oldSecrets,[profileId]:seal(entries)};vault.data.recipes={...oldRecipes,[profileId]:[...recipes.filter(r=>r.id!==recipe.id),recipe]};
  try{vault.persist();}catch{if(oldSecrets===undefined)delete vault.data.automationSecrets;else vault.data.automationSecrets=oldSecrets;if(oldRecipes===undefined)delete vault.data.recipes;else vault.data.recipes=oldRecipes;throw fail('本机加密保存未完成，原凭据保持不变','CREDENTIAL_STORAGE');}
  changed();configure(profileId);return {ok:true,saved:true,recipeId:recipe.id,secretName:recipe.binding.secretName,binding:recipe.binding,autoFill:true,autoSubmit:recipe.binding.autoSubmit};
 }
 return {preview,capture};
}
module.exports={ORIGIN,bindingOf,sameBinding,quipForm,quipAccountLoginTarget,probeExpression,unlockQuipAccount,makeRecipe,createSiteLoginManager};
