'use strict';
const {runRecipe}=require('./automation.cjs');
const {isRecoveryPage}=require('./credential-origins.cjs');
const PASSWORD='input[data-testid="unlock-password"], input#password';
const SUBMIT='button[data-testid="unlock-submit"]:not(:disabled)';
function unlockState(){
 const visible=e=>!!e&&e.getClientRects().length>0;
 const any=selector=>[...document.querySelectorAll(selector)].find(visible);
 const password=any('input[data-testid="unlock-password"], input#password');
 const submit=any('button[data-testid="unlock-submit"]');
 const account=any('[data-testid="account-menu-icon"], [data-testid="account-options-menu-button"], [data-testid="account-menu-icon-button"], [data-testid="account-list-menu-button"]');
 const error=any('#password-helper-text,[data-testid="unlock-page"] [role="alert"],.unlock-page__error-message');
 return {unlocked:!!account&&!password,password:!!password,canSubmit:!!password&&!!submit&&!submit.disabled,
  rejected:!!error&&/incorrect|invalid|wrong|不正确|错误|有误|不正確|錯誤/i.test(error.textContent||''),
  onboarding:!!any('[data-testid="onboarding-create-wallet"], [data-testid="onboarding-import-wallet"], [data-testid="onboarding-get-started-button"]')};
}
async function unlockMetaMask({recipe,browser,secrets,signal,onProgress=()=>{},timeoutMs=20000}){
 const state=async()=>{if(signal?.aborted)throw Object.assign(Error('解锁流程已停止'),{code:'TASK_CANCELLED'});if(await browser.evaluate(`(${isRecoveryPage.toString()})()`))throw Error('当前不是普通钱包解锁页，已停止');return browser.evaluate(`(${unlockState.toString()})()`);};
 const wait=async(predicate,message,rejectErrors=true)=>{const deadline=Date.now()+timeoutMs;while(Date.now()<deadline){const s=await state();if(s.onboarding)throw Object.assign(Error('这个环境的小狐狸尚未设置，请先在钱包内完成首次设置'),{code:'WALLET_NOT_INITIALIZED'});if(s.rejected&&rejectErrors)throw Object.assign(Error('钱包拒绝了解锁密码，请在本机核对已保存密码；没有自动重试'),{code:'WALLET_UNLOCK_REJECTED'});if(predicate(s))return s;await new Promise(r=>setTimeout(r,150));}throw Object.assign(Error(message),{code:'WALLET_UNLOCK_TIMEOUT'});};
 onProgress({index:1,total:3,label:'正在识别小狐狸解锁页面'});
 const initial=await wait(s=>s.unlocked||s.password,'未识别到小狐狸解锁页面，请核对钱包首次设置或版本',false);
 if(initial.unlocked)return {ok:true,steps:0,output:[{label:'小狐狸',text:'钱包已经解锁'}],completedAt:new Date().toISOString()};
 if(!secrets['wallet-password'])throw Object.assign(Error('请先在本机保存钱包解锁密码'),{code:'CREDENTIAL_REQUIRED'});
 onProgress({index:2,total:3,label:'正在填写本机加密凭据并等待解锁按钮'});
 await runRecipe({recipe:{...recipe,kind:'steps',steps:[{action:'secret',selector:PASSWORD,value:'wallet-password'}]},browser,getSecrets:()=>secrets,signal});
 await wait(s=>s.unlocked||s.canSubmit,'密码已填写，但钱包解锁按钮未就绪，未点击或重复尝试');
 if(!(await state()).unlocked)await runRecipe({recipe:{...recipe,kind:'steps',steps:[{action:'click',selector:SUBMIT}]},browser,getSecrets:()=>secrets,signal});
 onProgress({index:3,total:3,label:'已提交解锁，正在确认钱包实际状态'});
 await wait(s=>s.unlocked,'尚未确认钱包解锁成功，请在本机核对钱包提示；没有自动重试');
 return {ok:true,steps:3,output:[{label:'小狐狸',text:'钱包已确认解锁'}],completedAt:new Date().toISOString()};
}
module.exports={unlockMetaMask,unlockState};
