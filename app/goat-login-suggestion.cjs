'use strict';
const ORIGIN='https://flow-merchant.testnet3.goat.network';
// Isolated-world probe for the supported login page. It returns public account
// identity, coordinates and booleans only; an existing password is never read out.
function goatLoginSuggestion(){
 const no=stage=>({supported:false,diagnostic:{stage}});
 const url=new URL(location.href);
 if(location.protocol!=='https:'||location.origin!=='https://flow-merchant.testnet3.goat.network'||location.pathname!=='/login'||location.search||location.hash||url.username||url.password)return no('origin_or_path');
 const visible=e=>e.isConnected&&e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden'&&getComputedStyle(e).display!=='none'&&!e.closest('[inert]');
 const label=e=>[e.name,e.id,e.autocomplete,e.getAttribute('aria-label'),e.placeholder,...[...(e.labels||[])].map(x=>x.textContent)].filter(Boolean).join(' ');
 const controls=[...document.querySelectorAll('input,textarea,select,[contenteditable=true]')],passwords=controls.filter(e=>e.tagName==='INPUT'&&e.type==='password'&&visible(e)&&!e.disabled&&!e.readOnly);
 if(passwords.length!==1)return no('password_count');const target=passwords[0],form=target.form;
 if(!form||!form.isConnected)return no('login_form');
 const inputs=controls.filter(e=>e.form===form&&visible(e)),accounts=inputs.filter(e=>e.tagName==='INPUT'&&['text','email'].includes(e.type)&&/email|e-mail|username|user.?name|account|邮箱|邮件|账号/i.test(label(e)));
 if(accounts.length!==1)return no('account_count');const account=accounts[0],value=account.value.trim();
 // Only complete email identities are supported by this incremental path.
 if(!/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,63}$/.test(value)||value.length>320)return no('complete_account_required');
 if(inputs.some(e=>e!==target&&e!==account&&!(e.tagName==='INPUT'&&e.type==='checkbox'&&/remember|记住/i.test(label(e)))))return no('other_fields');
 if(controls.some(e=>e.form===form&&/recipient|amount|spender|signature|mnemonic|seed|private.?key|api.?key|token|otp|one.?time|recovery/i.test(label(e))))return no('sensitive_fields');
 const buttons=[...document.querySelectorAll('button,input[type=submit]')].filter(e=>e.form===form&&visible(e)&&e.type==='submit');
 if(buttons.length!==1||!/^(sign\s*in|log\s*in|login|登录|登入)$/i.test((buttons[0].innerText||buttons[0].value||'').trim()))return no('login_button');
 try{for(const action of [form.getAttribute('action'),buttons[0].getAttribute('formaction')].filter(Boolean)){const u=new URL(action,location.href);if(u.origin!==location.origin||u.username||u.password)return no('form_destination');}}catch{return no('form_destination');}
 if((buttons[0].getAttribute('formtarget')||form.getAttribute('target')||'_self')!=='_self')return no('form_target');
 // Navigation, a replaced form or a replaced input gets a new identity even
 // when its public account text happens to be unchanged.
 const tokens=window.__satlootSuggestionTokens||=(new WeakMap());let token=tokens.get(target);
 if(!token||token.form!==form||token.account!==account){token={form,account,id:crypto.randomUUID()};tokens.set(target,token);}
 const r=target.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;
 return{supported:true,needsPassword:true,origin:location.origin,path:location.pathname,account:value,formToken:token.id,hasValue:!!target.value,inputPoint:{x,y},inputUnobscured:document.elementFromPoint(x,y)===target};
}
function bindingOf(value){
 if(!value||value.origin!==ORIGIN||value.path!=='/login'||typeof value.account!=='string'||value.account.length>320||!/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,63}$/.test(value.account)||!/^[a-f0-9-]{36}$/.test(value.formToken))throw Error('当前 GOAT 登录表单或完整账号未通过核对');
 return{origin:ORIGIN,path:'/login',account:value.account,formToken:value.formToken};
}
const sameBinding=(a,b)=>!!a&&!!b&&['origin','path','account','formToken'].every(k=>a[k]===b[k]);
const probeExpression=()=>`(${goatLoginSuggestion.toString()})()`;
module.exports={ORIGIN,goatLoginSuggestion,bindingOf,sameBinding,probeExpression};
