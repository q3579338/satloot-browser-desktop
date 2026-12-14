'use strict';
// Isolated-world function for a deliberate local "fill current login" click.
// It never reads an existing password into a result, clicks or submits.
function fillSitePassword(binding,password){
 const denied=reason=>({ok:false,code:'CREDENTIAL_SCOPE',reason,filled:false,submitted:false});
 if(location.protocol!=='https:'||location.origin!==binding.origin||typeof password!=='string'||!password||password.length>10000)return denied('origin');
 const roots=[document];let count=0;
 for(let i=0;i<roots.length;i++)for(const e of roots[i].querySelectorAll('*')){if(++count>30000)return denied('page_size');if(e.shadowRoot)roots.push(e.shadowRoot);}
 const all=selector=>roots.flatMap(root=>[...root.querySelectorAll(selector)]);
 const visible=e=>e.isConnected&&e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden'&&getComputedStyle(e).display!=='none'&&!e.closest('[inert]');
 const passwords=all('input[type="password"]').filter(e=>visible(e)&&!e.disabled&&!e.readOnly);
 if(passwords.length!==1)return denied('password_count');
 const target=passwords[0];if(target.value)return denied('existing_password');
 const form=target.form;if(!form||!form.isConnected)return denied('login_form');
 const label=e=>[e.name,e.id,e.autocomplete,e.getAttribute('aria-label'),e.placeholder,...[...(e.labels||[])].map(x=>x.textContent)].filter(Boolean).join(' ');
 const inputs=all('input,textarea,select,[contenteditable=true]').filter(e=>visible(e)&&e.form===form);
 const accounts=inputs.filter(e=>e.tagName==='INPUT'&&['email','text'].includes(e.type)&&/email|e-mail|username|user.?name|account|邮箱|邮件|账号/i.test(label(e)));
 if(accounts.length!==1)return denied('account_count');const account=accounts[0];
 if(account.value.trim()&&account.value.trim()!==binding.account)return denied('account_mismatch');
 if((account.disabled||account.readOnly)&&account.value.trim()!==binding.account)return denied('account_locked');
 if(inputs.some(e=>e!==target&&e!==account&&!(e.tagName==='INPUT'&&e.type==='checkbox'&&/remember|记住/i.test(label(e)))))return denied('other_fields');
 const buttons=all('button,input[type="submit"]').filter(e=>visible(e)&&e.form===form&&(e.tagName==='BUTTON'?e.type==='submit':true));
 if(buttons.length!==1||!/^(sign\s*in|log\s*in|login|登录|登入)$/i.test((buttons[0].innerText||buttons[0].value||'').trim())||buttons[0].disabled)return denied('login_button');
 try{for(const action of [form.getAttribute('action'),buttons[0].getAttribute('formaction')].filter(Boolean))if(new URL(action,location.href).origin!==binding.origin)return denied('form_destination');}catch{return denied('form_destination');}
 if((buttons[0].getAttribute('formtarget')||form.getAttribute('target')||'_self')!=='_self')return denied('form_target');
 // Every check above completes before either field changes. Recheck connection
 // and origin immediately before applying native setters in this synchronous turn.
 if(!target.isConnected||!account.isConnected||location.origin!==binding.origin||target.form!==form||account.form!==form)return denied('changed');
 (window.__satlootCredentialFields||=new WeakSet()).add(target);
 const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
 if(!account.value.trim()){setter.call(account,binding.account);account.dispatchEvent(new Event('input',{bubbles:true}));account.dispatchEvent(new Event('change',{bubbles:true}));}
 // A framework event could replace fields or navigate; fail closed before the
 // password write and never keep a stale element reference across that change.
 if(location.origin!==binding.origin||!target.isConnected||!account.isConnected||account.value.trim()!==binding.account||target.form!==form||account.form!==form||target.value||target.type!=='password'||target.disabled||target.readOnly)return denied('changed_after_account');
 if(all('input[type="password"]').filter(e=>visible(e)&&!e.disabled&&!e.readOnly).length!==1||all('input,textarea,select,[contenteditable=true]').filter(e=>visible(e)&&e.form===form).some(e=>!inputs.includes(e)))return denied('controls_changed');
 try{for(const action of [form.getAttribute('action'),buttons[0].getAttribute('formaction')].filter(Boolean))if(new URL(action,location.href).origin!==binding.origin)return denied('form_destination_changed');}catch{return denied('form_destination_changed');}
 if(!buttons[0].isConnected||buttons[0].form!==form||buttons[0].disabled||(buttons[0].getAttribute('formtarget')||form.getAttribute('target')||'_self')!=='_self')return denied('submit_changed');
 setter.call(target,password);target.dispatchEvent(new Event('input',{bubbles:true}));target.dispatchEvent(new Event('change',{bubbles:true}));
 if(location.origin!==binding.origin||!target.isConnected||!account.isConnected||target.form!==form||account.form!==form||account.value.trim()!==binding.account)return denied('changed_after_password');
 return{ok:true,filled:true,hasValue:!!target.value,submitted:false};
}
module.exports={fillSitePassword};
