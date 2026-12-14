// Shared operation semantics for direct controls and saved recipes. Normal
// submit buttons are allowed; a recipe never pre-approves future wallet use.
function riskyElement(e, explain=false, dom) {
  const diagnosticOnly=explain==='legal-scope-diagnostic';
  const result=reason=>explain?reason:!!reason;
  const get = (k) => e.getAttribute?.(k) || "";
  // Also used by saved recipes, so keep a self-contained composed-text
  // fallback when the isolated agent has not supplied its DOM helpers.
  const composedText = (node,limit=2000,status=null) => {
    if (!node) return '';
    if (dom?.text){const value=dom.text(node,limit+1);if(status)status.complete=value.length<=limit;return value.slice(0,limit);}
    const parts=[],seen=new Set();let count=0,length=0,complete=true;
    const append=value=>{const text=String(value||'');if(length+text.length>limit){complete=false;parts.push(text.slice(0,limit-length));length=limit;}else{parts.push(text);length+=text.length;}};
    const walk=n=>{
      if(!n||seen.has(n))return;if(count++>50000||length>=limit){complete=false;return;}seen.add(n);
      if(n.nodeType===3){append(n.textContent||'');return;}
      if(n.matches?.('script,style,input,textarea,select'))return;
      const assigned=n.tagName==='SLOT'?n.assignedNodes?.({flatten:true}):null;
      const children=assigned?.length?assigned:n.shadowRoot?.childNodes||n.childNodes;
      if(children){for(const child of children)walk(child);if(n.shadowRoot)append(' ');}
      else append(n.innerText||n.textContent||'');
      if(/^(?:P|DIV|SECTION|ARTICLE|MAIN|ASIDE|HEADER|FOOTER|H[1-6]|LI|UL|OL|TABLE|TR|TD|TH|DL|DT|DD|BLOCKQUOTE|PRE|FORM|DIALOG)$/.test(n.tagName||''))append('\n');
    };walk(node);if(status)status.complete=complete;return parts.join('');
  };
  const renderedText=composedText(e);
  const text = String(
    get("aria-label") ||
      e.labels?.[0]?.innerText ||
      renderedText ||
      get("title") ||
      "",
  )
    .replace(/\s+/g, " ")
    .trim();
  const financialLabel=/^(?:确认支付|支付|转账|发送交易|签名|购买|授权)|^(?:sign|transfer|pay|purchase|approve)\b|confirm[-_ ]?(?:transaction|transfer|payment|approval)/i;
  const rendered=String(renderedText).replace(/\s+/g,' ').trim();
  const loginLabel=/^(?:登录|登入|解锁|解锁并登录|sign in|log in|unlock|unlock and sign in)$/i;
  const form=e.form;
  const isExtension=typeof location!=='undefined'&&location.protocol==='chrome-extension:';
  // The bundled X panel saves settings through its extension worker. Recognize
  // that exact form, keeping external credential submissions on the normal path.
  const isModelSettingsSave=isExtension&&location.hostname==='nmolalnhcnpfndhfnnihppnafbgikpnc'&&
    location.pathname==='/settings.html'&&!location.search&&!location.hash&&
    e.tagName==='BUTTON'&&e.type==='submit'&&text==='保存模型设置'&&rendered===text&&
    form?.id==='form'&&!form.hasAttribute('action')&&!form.hasAttribute('target')&&
    !['formaction','formtarget','formmethod'].some(attr=>e.hasAttribute(attr));
  const fields=form?[...form.querySelectorAll('input,textarea,select')]:[];
  const modelControls=isModelSettingsSave?[...form.elements].filter(field=>field.tagName!=='BUTTON'):[];
  const modelFields=['provider:SELECT:select-one','endpoint:INPUT:url','key:INPUT:password','model:INPUT:text','style:TEXTAREA:textarea'];
  const recognizedModelForm=modelControls.length===modelFields.length&&
    modelFields.every(identity=>modelControls.some(field=>[field.id,field.tagName,field.type].join(':')===identity));
  // A translated wallet confirmation may be labelled "Sign in". Its known
  // request-control identity must reach the wallet policy before login labels.
  if(isExtension&&
    /confirm|approve|connect|permission|signature/i.test(get('data-testid')))
    return result('钱包请求需要按来源、链、金额和权限核验；符合已授权策略时自动执行');
  if(recognizedModelForm){
    const provider=modelControls.find(field=>field.id==='provider').value;
    const inactiveCredentials=modelControls.filter(field=>['endpoint','key'].includes(field.id)).every(field=>field.disabled);
    if(['codex','grok'].includes(provider)&&inactiveCredentials)return result(null);
  }
  if (loginLabel.test(text)&&(!rendered||loginLabel.test(rendered))&&!financialLabel.test(get('data-testid'))) return result(null);
  // Wallet confirmations must reach the request policy even when translated
  // labels say only "Continue" or "确认" rather than the word "Sign".
  // A button outside a form still reports type=submit by default. That alone
  // must not turn a wallet account menu into a pending-request confirmation.
  if (isExtension && !recognizedModelForm &&
      (/confirm|approve|submit|connect|permission|signature/i.test(get('data-testid')) ||
       /^(?:确认|確認|连接|連接|连接钱包|继续|繼續|下一步|允许|允許|confirm|approve|sign|submit|connect|continue|next|allow)$/i.test(text) || e.form&&/^(?:submit|reset)$/i.test(e.type))) return result('钱包请求需要按来源、链、金额和权限核验；符合已授权策略时自动执行');
  // A submit type or the words Submit/Confirm are not enough to infer risk.
  // Use the actual form destination and operation semantics, without values.
  // Known hidden anti-CSRF controls are request-integrity metadata, not keys.
  // Check names only; never inspect their values or skip arbitrary hidden fields.
  const csrfName=/^(?:_csrf|csrf_token|_token|authenticity_token|csrfmiddlewaretoken|__RequestVerificationToken)$/i;
  const credentialFields=fields.filter(field=>!(field.type==='hidden'&&[field.name,field.id].some(value=>csrfName.test(value||''))&&[field.name,field.id,field.autocomplete].every(value=>!value||csrfName.test(value))));
  const semantic=credentialFields.map(field=>[field.name,field.id,field.autocomplete].join(' ')).join(' ');
  let scope=dom?.closest?dom.closest(e,'[role=dialog],dialog,[aria-modal=true]'):null;
  if(!dom)for(let n=e;n;n=n.assignedSlot||n.parentElement||n.getRootNode?.().host)if(n.matches?.('[role=dialog],dialog,[aria-modal=true]')){scope=n;break;}
  scope ||= e.closest?.('[role=dialog],dialog,[aria-modal=true]');
  const context=composedText(scope);
  // Ordinary web authorization belongs to the upstream task owner. Labels,
  // legal prose and form destinations do not request a second local approval.
  if(diagnosticOnly)return null;
  if(financialLabel.test(text+' '+get('data-testid')) || financialLabel.test(rendered) ||
      /(?:amount|recipient|allowance|spender|transaction|signature|payment|转账金额|收款地址|授权额度)/i.test(semantic) ||
      /^(?:confirm|continue|next|确认|確認|继续|下一步)$/i.test(text)&&/transfer|payment|allowance|unlimited|sign transaction|转账|支付|无限授权|发送交易/i.test(context))return result('该动作涉及资金、签名或资产权限，尚不能从网页按钮核实金额及授权范围；需核对真实请求');
  if(form&&/^(?:submit|reset)$/i.test(e.type)){
    if(/private|mnemonic|seed|recovery|api.?key|token|secret|signature|authorization|助记|私钥|恢复词/i.test(semantic))return result('此表单包含密钥、恢复材料或权限字段，普通提交不会自动执行');
    const credential=fields.some(field=>field.type==='password'||/password|passphrase|密码|口令/i.test([field.name,field.id,field.autocomplete].join(' ')));
    if(credential&&typeof location!=='undefined'&&location.protocol==='https:'&&/^(?:继续|下一步|continue|next)$/i.test(text))return result(null);
    if(credential)return result('这是账户凭据提交，需要识别对应的登录表单；已识别的登录由专用路径直接执行');
  }
  return result(null);
}
// Permit native saved-password suggestion navigation, never password text,
// editing/deletion, reveal, clipboard shortcuts or implicit form submission.
function passwordNavigationRequest(input, observation, url) {
  if(input?.action!=='press'||!['ArrowDown','ArrowUp','Tab','Escape'].includes(input.value))return false;
  try{if(new URL(url).protocol!=='https:')return false;}catch{return false;}
  const target=input.target||{},ref=input.ref||target.ref;
  const matches=(observation?.elements||[]).filter(e=>ref?e.ref===ref:target.selector?e.selector===target.selector:target.name?e.name===target.name&&(!target.role||e.role===target.role):false);
  return matches.length===1&&matches[0].credentialNavigation===true;
}
function passwordSuggestionClickRequest(input, observation, url) {
  return input?.action==='click'&&passwordNavigationRequest({...input,action:'press',value:'ArrowDown'},observation,url);
}
function passwordSuggestionSelectRequest(input, observation, url) {
  return input?.action==='select'&&input.value==='chrome-saved'&&passwordNavigationRequest({...input,action:'press',value:'ArrowDown'},observation,url);
}
function accountLoginSubmitRequest(input, observation, url) {
  if(input?.action!=='click')return false;
  try{const u=new URL(url);if(u.origin!=='https://account.quip.network'||!/^\/accounts\/[a-fA-F0-9]{64}:v\d+\.\d+$/.test(u.pathname))return false;}catch{return false;}
  const target=input.target||{},ref=input.ref||target.ref;
  const matches=(observation?.elements||[]).filter(e=>ref?e.ref===ref:target.selector?e.selector===target.selector:target.name?e.name===target.name&&(!target.role||e.role===target.role):false);
  return matches.length===1&&matches[0].accountLoginSubmit===true&&matches[0].role==='button';
}
function ordinaryLoginRequest(input, observation, url) {
  if(!['click','fill'].includes(input?.action))return false;
  try{if(new URL(url).protocol!=='https:')return false;}catch{return false;}
  const target=input.target||{},ref=input.ref||target.ref;
  const matches=(observation?.elements||[]).filter(e=>ref?e.ref===ref:target.selector?e.selector===target.selector:target.name?e.name===target.name&&(!target.role||e.role===target.role):false);
  const entry=matches[0]?.loginEntryNavigation;
  // This is an isolated-DOM observation marker, not a caller destination or a
  // label whitelist. agentDOM revalidates its source and form/tab binding.
  const route=new URL(url),navigationEntry=input.action==='click'&&['tab','button'].includes(matches[0]?.role)&&entry?.kind==='auth-entry-navigation'&&
    ['signin','apply','invite'].includes(entry.source)&&['signin','apply','invite'].includes(entry.target)&&
    entry.source!==entry.target&&(route.pathname==='/apply'?entry.source==='apply':['signin','invite'].includes(entry.source))&&
    entry.destination==='https://flow-merchant.testnet3.goat.network'+(entry.target==='apply'?'/apply':'/login')&&
    route.origin==='https://flow-merchant.testnet3.goat.network'&&['/login','/apply'].includes(route.pathname);
  return matches.length===1&&(input.action==='click'?matches[0].ordinaryLoginAction===true||navigationEntry:matches[0].ordinaryLoginField===true&&matches[0].sensitive===false);
}
// Native dialogs cannot inspect a blocked DOM or verify a wallet request. Never
// use this transport as an alternate wallet/credential approval route.
function nativeDialogRisk(dialog,url) {
  let route;try{route=new URL(url);}catch{return '无法核实弹窗页面来源';}
  if(!['http:','https:'].includes(route.protocol))return '钱包或非网页弹窗须通过专用流程处理';
  let pathname;try{pathname=decodeURIComponent(route.pathname);}catch{return '无法核实弹窗页面路径';}
  const text=String(dialog?.message||'')+' '+pathname;
  if(/private.?key|mnemonic|seed(?:\s+phrase)?|recovery|password|passphrase|secret|助记|私钥|恢复词|密码|口令|transfer|transaction|signature|allowance|spender|permit\b|unlimited|支付|付款|扣款|转账|签名|无限授权|资产授权/i.test(text))return '弹窗涉及钱包、资金或敏感凭据，须通过专用流程核验';
  return null;
}
module.exports = { nativeDialogRisk, riskyElement, passwordNavigationRequest, passwordSuggestionClickRequest, passwordSuggestionSelectRequest, accountLoginSubmitRequest, ordinaryLoginRequest };
