// Runs in a private isolated Chromium world. No website script, cookie or token
// store is evaluated. Refs point at real DOM nodes and never survive a revision.
function agentDOM(input, recoveryGuard, riskGuard, accountLoginGuard) {
  const fail = (code, message) => ({ failure: { code, message } });
  if (input.kind === 'action' && input.deadlineAt && Date.now() >= input.deadlineAt)
    return fail('COMMAND_EXPIRED', '本次操作已过期，请重新读取页面');
  // Discover each open root once per command. Never enter frames or closed
  // roots; the same root inventory serves reads, targeting and observation.
  const roots = [document], shadowRoots = [];
  let nodeCount = 0;
  for (let i = 0; i < roots.length; i++) {
    for (const e of roots[i].querySelectorAll('*')) {
      if (++nodeCount > 50000) return fail('DOM_LIMIT', '页面结构超过安全读取上限，未执行操作');
      if (e.shadowRoot) { roots.push(e.shadowRoot); shadowRoots.push(e.shadowRoot); }
    }
  }
  const parent = e => e?.assignedSlot || e?.parentElement || e?.getRootNode?.().host || null;
  const contains = (root, e) => { for (let n = e; n; n = parent(n)) if (n === root) return true; return false; };
  const closest = (e, selector) => { for (let n = e; n; n = parent(n)) if (n.matches?.(selector)) return n; return null; };
  const query = (selector, root = document) => roots.flatMap(r => [...r.querySelectorAll(selector)])
    .filter(e => root === document || e !== root && contains(root, e));
  const presented = (e) => {
    if (!e?.isConnected) return false;
    for (let n = e; n; n = parent(n)) {
      const style = getComputedStyle(n);
      if (n.hasAttribute('inert') || n.hidden || style.visibility === 'hidden' || style.visibility === 'collapse' || style.display === 'none') return false;
    }
    return true;
  };
  const visible = e => presented(e) && !!e.getClientRects().length;
  const readText = (root, limit = 12000) => {
    const parts = [], seen = new Set(); let length = 0;
    const walk = node => {
      if (!node || seen.has(node) || length >= limit) return;
      seen.add(node);
      if (node.nodeType === 3) { const text = node.textContent || ''; parts.push(text.slice(0, limit - length)); length += text.length; return; }
      if (node.nodeType === 1) {
        if (node.matches('script,style,noscript,input,textarea,select') || !presented(node)) return;
        if (node.tagName === 'SLOT') {
          const assigned = node.assignedNodes({ flatten: true });
          (assigned.length ? assigned : node.childNodes).forEach(walk); return;
        }
        if (node.shadowRoot) { node.shadowRoot.childNodes.forEach(walk); parts.push('\n'); return; }
      }
      node.childNodes?.forEach(walk);
      if (node.nodeType === 1 && /^(block|flex|grid|table|list-item)/.test(getComputedStyle(node).display)) parts.push('\n');
    };
    walk(root); return parts.join('').slice(0, limit);
  };
  const deepElementFromPoint = (x, y) => {
    let hit = document.elementFromPoint(x, y);
    const seen = new Set();
    while (hit?.shadowRoot && !seen.has(hit)) {
      seen.add(hit);
      const child = hit.shadowRoot.elementFromPoint(x, y);
      if (!child || child === hit) break;
      hit = child;
    }
    return hit;
  };
  const helpers = { text: readText, query, closest, visible, legalScopeCache:new WeakMap() };
  if (recoveryGuard(helpers))
    return fail("SENSITIVE_PAGE", "钱包恢复材料只允许本机专用加密导出界面处理");
  const guardedRisk = (e, explain = false) => riskGuard(e, explain, helpers);
  const clean = (s) =>
    String(s || "")
      .replace(/\s+/g, " ")
      .trim();
  const label = e => readText(e.labels?.[0]);
  const name = (e) =>
    clean(
      e.getAttribute("aria-label") ||
        (e.getAttribute("aria-labelledby") || "")
          .split(" ")
          .map((id) => readText(e.getRootNode().getElementById?.(id) || document.getElementById(id)))
          .join(" ") ||
        label(e) ||
        e.getAttribute("placeholder") ||
        e.getAttribute("title") ||
        (["INPUT", "TEXTAREA", "SELECT"].includes(e.tagName)
          ? e.name
          : readText(e)) ||
        "",
    ).slice(0, 220);
  const sensitive = (e) =>
    window.__satlootCredentialFields?.has(e) ||
    e.type === "password" ||
    /password|passphrase|token|secret|api.?key|mnemonic|seed|private.?key|助记|私钥|密码|口令|验证码|one-time-code/i.test(
      [
        e.id,
        e.name,
        e.getAttribute("autocomplete"),
        e.getAttribute("aria-label"),
        e.getAttribute("placeholder"),
        label(e),
        name(e),
      ].join(" "),
    );
  const passwordNavigation = (e) =>
    location.protocol === 'https:' && ['INPUT','TEXTAREA'].includes(e.tagName) &&
    (e.type === 'password' || /password|passphrase|密码|口令/i.test([name(e),e.id,e.name,label(e)].join(' '))) &&
    !/token|api.?key|mnemonic|seed|private.?key|one.?time|otp|recovery|助记|私钥|验证码/i.test([name(e),e.id,e.name,e.autocomplete,label(e)].join(' '));
  const roles = {
    BUTTON: "button",
    A: "link",
    TEXTAREA: "textbox",
    SELECT: "combobox",
  };
  const role = (e) =>
    e.getAttribute("role") ||
    roles[e.tagName] ||
    (e.tagName === "INPUT"
      ? {
          checkbox: "checkbox",
          radio: "radio",
          file: "file",
          submit: "button",
          button: "button",
        }[e.type] || "textbox"
      : e.isContentEditable
        ? "textbox"
        : "control");
  const disabled = (e) =>
    !!(e.disabled || e.getAttribute("aria-disabled") === "true");
  const ordinaryLoginAction=e=>location.protocol==='https:'&&['button','link'].includes(role(e))&&
    /^(?:登录|登入|解锁|解锁并登录|sign in|log in|unlock|unlock and sign in|继续|下一步|continue|next|(?:sign in|continue) with (?:google|apple|github)|使用\s*(?:Google|Apple|GitHub)\s*继续)$/i.test(name(e))&&!guardedRisk(e);
  const ordinaryLoginField=e=>location.protocol==='https:'&&e.tagName==='INPUT'&&['text','email','tel'].includes(e.type)&&!sensitive(e)&&
    /email|username|login|phone|邮箱|用户名|手机号/i.test([name(e),e.name,e.id,e.autocomplete].join(' '));
  function loginEntryNavigation(e){
    // Public GOAT bundle index-DhB-6MNY.js defines an authentication-entry
    // graph: signin/invite tabs in /login, application tabs in /apply, plus two
    // explicit navigation helper buttons. Registration remains a separate POST.
    // Validate the graph's source/form/control binding, never a word whitelist.
    const path=location.pathname,apply=path==='/apply';
    if(location.origin!=='https://flow-merchant.testnet3.goat.network'||!['/login','/apply'].includes(path)||
      e.tagName!=='BUTTON'||e.type!=='button'||guardedRisk(e))return null;
    const main=closest(e,apply?'main#apply-main':'main#login-main');if(!main)return null;
    const lists=query('[role=tablist]',main);if(lists.length!==1)return null;const list=lists[0];
    if(list.getAttribute('aria-label')!==(apply?'Merchant access':'Account access'))return null;
    const tabs=query('[role=tab]',list),kinds=['signin','apply','invite'],names=['Sign in','Apply','Use invite'];
    if(tabs.length!==3||!tabs[0].id.endsWith('-signin-tab'))return null;
    const prefix=tabs[0].id.slice(0,-'signin-tab'.length),selected=tabs.filter(tab=>tab.getAttribute('aria-selected')==='true');
    if(selected.length!==1)return null;const current=kinds[tabs.indexOf(selected[0])];
    if(apply?current!=='apply':!['signin','invite'].includes(current))return null;
    if(tabs.some((tab,i)=>!visible(tab)||disabled(tab)||tab.tagName!=='BUTTON'||tab.type!=='button'||tab.form||name(tab)!==names[i]||
      tab.id!==prefix+kinds[i]+'-tab'||tab.getAttribute('aria-controls')!==prefix+kinds[i]+'-panel'||
      tab.getAttribute('aria-selected')!==(tab===selected[0]?'true':'false')))return null;
    const forms=query('form',main).filter(visible);if(forms.length>1)return null;
    const form=forms[0]||null,fields=form?query('input,textarea,select',form):[],submit=form?query('button[type=submit],input[type=submit]',form).filter(visible):[];
    if(form){
      const expected=current==='signin'?['email','password']:current==='invite'?['text','email','password']:['text','text','email','password'];
      if(fields.length!==expected.length||fields.some((f,i)=>f.tagName!=='INPUT'||f.type!==expected[i]||!visible(f)||
        f.type!=='password'&&sensitive(f)||/amount|recipient|spender|allowance|transaction|signature|seed|private.?key|recovery/i.test([f.id,f.name].join(' ')))||
        submit.length!==1||name(submit[0])!=={signin:'Sign in',invite:'Register',apply:'Submit application'}[current])return null;
      try{if(new URL(form.action,location.href).href!==new URL(location.href).href||form.target)return null;}catch{return null;}
    }else if(!apply||query('[role=status]',main).filter(visible).length!==1)return null;
    let target=null;const index=tabs.indexOf(e);
    if(index>=0&&role(e)==='tab'&&!e.form&&kinds[index]!==current)target=kinds[index];
    else if(role(e)==='button'&&current==='signin'&&name(e)==='Apply for access'&&form&&e.form===form)target='apply';
    else if(role(e)==='button'&&apply&&!form&&!e.form&&name(e)==='Back to sign in')target='signin';
    if(!target||e.hasAttribute('formaction')||e.hasAttribute('formtarget'))return null;
    return {form,list,key:JSON.stringify([location.href,current,target,tabs.map(tab=>signature(tab)),form?.action,form?.method,fields.map(f=>[f.type,f.id,f.name,f.autocomplete])]),
      marker:{kind:'auth-entry-navigation',source:current,target,destination:location.origin+(target==='apply'?'/apply':'/login')}};
  }
  let s = window.__satlootAgentV2;
  const structural = (r) => {
    if (
      r.type === "attributes" &&
      r.attributeName === "value" &&
      ["INPUT", "TEXTAREA", "SELECT"].includes(r.target.tagName)
    )
      return false;
    // React updates hidden password-manager identity inputs too. Include their
    // observed metadata when coalescing no-op name/type writes; a real change
    // still advances the revision. No credential value is part of this check.
    if(r.type==='attributes'&&['name','type'].includes(r.attributeName)&&s?.controlBaselines){
      const baseline=s.controlBaselines.get(r.target);
      if(baseline&&baseline===signature(r.target))return false;
    }
    if (r.type === "attributes" && s?.refs) {
      const known = [...s.refs.values()].find((x) => x.e === r.target);
      if (known && r.oldValue === r.target.getAttribute(r.attributeName) && known.signature === signature(r.target)) return false;
    }
    return true;
  };
  const changed = (records) => {
    for (const record of records) {
      if (
        record.type === "attributes" &&
        !/^(disabled|checked|selected|value|hidden|aria-disabled|aria-checked|aria-selected|aria-hidden)$/.test(
          record.attributeName,
        )
      )
        continue;
      let node =
        record.target.nodeType === 1
          ? record.target
          : record.target.parentElement || record.target.host;
      const tick = ++s.mutationSerial;
      while (node) {
        s.nodeMutations.set(node, tick);
        node = parent(node);
      }
    }
    const changes = records.filter(structural);
    if (!changes.length) return;
    s.revision++;
    s.lastChanges = changes.slice(-8).map((r) => ({
      type: r.type,
      attribute: r.attributeName || null,
      tag:
        r.target.nodeType === 1
          ? r.target.tagName
          : (r.target.parentElement || r.target.host)?.tagName || null,
    }));
  };
  if (!s) {
    s = {
      doc: input.documentId || String(Math.random()),
      revision: 0,
      refs: new Map(),
      nodeMutations: new WeakMap(),
      nodeTokens: new WeakMap(),
      mutationSerial: 0,
      nodeSerial: 0,
      id: null,
      url: location.href,
    };
    s.observer = new MutationObserver(changed);
    s.observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeOldValue: true,
      characterData: true,
    });
    window.__satlootAgentV2 = s;
  }
  s.nodeMutations ||= new WeakMap();
  s.nodeTokens ||= new WeakMap();
  s.mutationSerial ||= 0;
  s.nodeSerial ||= 0;
  s.shadowRoots ||= new Set();
  // attachShadow on an existing host emits no MutationRecord. Comparing the
  // open-root inventory before every command also invalidates that old read.
  const currentRoots = new Set(shadowRoots);
  const rootsChanged = shadowRoots.some(root => !s.shadowRoots.has(root)) || [...s.shadowRoots].some(root => !currentRoots.has(root));
  const removedRoot = [...s.shadowRoots].some(root => !currentRoots.has(root));
  if (removedRoot) {
    changed(s.observer.takeRecords());
    s.observer.disconnect();
    s.observer.observe(document.documentElement, {subtree:true,childList:true,attributes:true,attributeOldValue:true,characterData:true});
  }
  for (const root of shadowRoots) if (removedRoot || !s.shadowRoots.has(root)) s.observer.observe(root, {
    subtree: true, childList: true, attributes: true, attributeOldValue: true, characterData: true,
  });
  if (rootsChanged && s.id) s.revision++;
  s.shadowRoots = currentRoots;
  const flush = () => {
    changed(s.observer.takeRecords());
  };
  flush();
  function signature(e) {
    return [
      e.tagName,
      e.type,
      e.id,
      e.name,
      role(e),
      name(e),
      disabled(e),
      visible(e),
      e.getAttribute("href"),
      !!e.readOnly,
      !!e.required,
      e.autocomplete || '',
      e.getAttribute('form'),
      e.getAttribute('formaction'),
      e.getAttribute('formtarget'),
      e.getAttribute('data-testid'),
    ].join("|");
  }
  // Fixed read-only navigation diagnostics. Never emit query/fragment values,
  // userinfo, non-HTTP payloads or arbitrary attributes/input values.
  function destinationSummary(raw,base=location.href){
    const item={present:raw!=null,empty:raw!=null&&!String(raw).trim(),resolved:false,protocol:null,origin:null,documentPath:false,sensitivePath:false,pathLength:0,pathSegments:0,pathRedacted:true,hasQuery:false,hasFragment:false,hasCredentials:false,pathTruncated:false,fragmentKind:'none'};
    if(raw==null)return item;
    try{const url=new URL(raw,base);item.resolved=true;item.protocol=url.protocol;item.hasQuery=!!url.search;item.hasFragment=!!url.hash;item.hasCredentials=!!(url.username||url.password);item.fragmentKind=url.hash?'unknown-route':'none';
      if(['http:','https:'].includes(url.protocol)){
        item.origin=url.origin;item.pathLength=url.pathname.length;item.pathTruncated=url.pathname.length>300;
        const decoded=decodeURIComponent(url.pathname),segments=decoded.toLowerCase().split('/').filter(Boolean);item.pathSegments=segments.length;
        item.documentPath=!item.pathTruncated&&segments.length>0&&segments.every((part,index)=>/^(?:legal|docs|documents|tos|terms|terms-of-service|terms-of-use|terms-and-conditions|airdrop-terms|airdrop-terms-and-conditions|privacy|privacy-policy|privacy-notice)$/.test(index===segments.length-1?part.replace(/\.(?:html?|pdf)$/,''):part))&&segments.some(part=>/^(?:tos|terms|airdrop-terms|privacy)(?:-|\.|$)/.test(part));
        item.sensitivePath=/\b(?:reset|magic|oauth|callback|code|token|login|signin|auth|accept|agree|confirm|submit|approve|authorize|pay|payment|spender|signature|delete|publish)\b/i.test(decoded.replace(/([a-z])([A-Z])/g,'$1 $2').replace(/[-_/]/g,' '));
        if(url.hash){const fragment=decodeURIComponent(url.hash.slice(1));item.fragmentKind=/^(?:definitions|introduction|eligibility|privacy|terms|conditions|section-\d+)$/i.test(fragment)?'document-section':'unknown-route';}
      }
    }catch{}
    return item;
  }
  function controlDiagnostics(e){
    const attr=key=>e.getAttribute(key),targetKind=value=>!value?'default':/^_(?:self|blank|parent|top)$/i.test(value)?value.toLowerCase():'named';
    const form=e.form||null;
    if(e.tagName==='A'||role(e)==='link')return {kind:'link',nativeAnchor:e.tagName==='A',destination:destinationSummary(attr('href'),e.baseURI||location.href),download:e.hasAttribute('download'),ping:!!attr('ping'),scriptHandler:e.getAttributeNames().some(key=>/^on/i.test(key)&&attr(key))||typeof e.onclick==='function',formAssociated:!!form||!!closest(e,'form')||e.hasAttribute('form'),formOverrides:['formaction','formmethod','formtarget'].some(key=>e.hasAttribute(key)),target:targetKind(attr('target'))};
    if(e.tagName!=='BUTTON'&&role(e)!=='button')return null;
    const item={kind:'button',nativeButton:e.tagName==='BUTTON',type:['button','submit','reset'].includes(e.type)?e.type:'unknown',hasId:!!e.id,hasControlName:!!e.name,hasTestId:!!attr('data-testid'),formAssociated:!!form};
    if(location.origin==='https://airdrop.genlayer.com'&&location.pathname==='/'&&e.tagName==='BUTTON'&&/^(?:accept|agree|i agree)$/i.test(name(e))&&/^(?:accept|agree|i agree)$/i.test(readText(e).trim())){
      const stats=guardedRisk(e,'legal-scope-diagnostic');
      if(stats&&typeof stats==='object'&&typeof stats.complete==='boolean')item.legalScope=stats;
    }
    if(form){
      const inherit=(own,key,fallback)=>attr(own)??form.getAttribute(key)??fallback;
      const method=String(inherit('formmethod','method',form.method)||'get').toLowerCase();
      item.form={destination:destinationSummary(inherit('formaction','action',form.action)||location.href,e.baseURI||location.href),method:['get','post','dialog'].includes(method)?method:'unknown',target:targetKind(inherit('formtarget','target',form.target)),overrides:{action:e.hasAttribute('formaction'),method:e.hasAttribute('formmethod'),target:e.hasAttribute('formtarget')}};
    }
    return item;
  }
  function formSnapshot(e){
    const form=e.form;if(!form)return null;
    const controls=[...form.elements].map(field=>{
      // Sensitive values stay opaque. Compare public selections and addresses
      // so property-only account changes cannot use an old observed button.
      let value=null;
      if(!sensitive(field)&&['INPUT','TEXTAREA','SELECT'].includes(field.tagName)){
        if(visible(field))value=String(field.value||'').slice(0,1000);
        else if(field.tagName==='INPUT'&&field.type==='text'&&field.readOnly&&field.autocomplete==='username'&&/^0x[a-fA-F0-9]{40}$/.test(field.value))value=field.value.toLowerCase();
      }
      if(!s.nodeTokens.has(field))s.nodeTokens.set(field,++s.nodeSerial);
      return [s.nodeTokens.get(field),signature(field),value];
    });
    return {form,key:JSON.stringify([form.id,form.action,form.method,form.target,form.enctype,e.formAction||'',e.formTarget||'',controls])};
  }
  function resolve(target) {
    if (target?.ref) {
      const r = s.refs.get(target.ref);
      if (!r || !r.e.isConnected || signature(r.e) !== r.signature) return null;
      return r.e;
    }
    let list = [];
    if (target?.selector) {
      try {
        list = query(target.selector);
      } catch {
        return null;
      }
    } else if (target?.name) {
      list = [
        ...query(
          "a,button,input,textarea,select,[role],[contenteditable=true]",
        ),
      ].filter(
        (e) =>
          name(e) === target.name && (!target.role || role(e) === target.role),
      );
    }
    list = list.filter(
      (e) => visible(e) || (e.tagName === "INPUT" && e.type === "file"),
    );
    return list.length === 1 ? list[0] : null;
  }
  if(input.kind==='close_probe'){
    const controls=!!query('input,textarea,select,[contenteditable]:not([contenteditable="false"]),form,iframe,frame,[role="textbox"]').length;
    const text=controls?'':readText(document.body,100000).trim().slice(0,100000);
    return {url:location.href,title:document.title||'',documentId:s.doc,revision:s.revision,visible:document.visibilityState==='visible',controls,beforeUnload:typeof window.onbeforeunload==='function',opener:!!window.opener&&!window.opener.closed,media:!!query('canvas,video,audio,[role="application"]').length,text,blank:!controls&&!text,bareError:/^(?:Forbidden|Access Denied|Not Found|403(?: Forbidden)?|404(?: Not Found)?)$/i.test(text)};
  }
  if (input.kind === "inspect") {
    let root = document.body;
    if (input.region) {
      try {
        const nodes = query(input.region);
        if (nodes.length !== 1)
          return fail("REGION_NOT_FOUND", "指定区域不唯一或尚未出现");
        root = nodes[0];
      } catch {
        return fail("INVALID_ARGUMENT", "区域选择器不正确");
      }
    }
    const elements = [];
    s.refs = new Map();
    s.controlBaselines=new WeakMap();
    for(const field of query('input,textarea,select')){
      if(sensitive(field))(window.__satlootCredentialFields||=new WeakSet()).add(field);
      s.controlBaselines.set(field,signature(field));
    }
    s.id = input.observationId;
    s.url = location.href;
    const selector =
      "a,button,input,textarea,select,[role=button],[role=checkbox],[role=radio],[role=tab],[role=combobox],[role=switch],[role=option],[role=menuitem],[role=menuitemradio],[role=menuitemcheckbox],[contenteditable=true]";
    for (const e of query(selector, root)) {
      const file = e.tagName === "INPUT" && e.type === "file";
      if ((!visible(e) && !file) || elements.length >= 200) continue;
      const ref = "e" + (elements.length + 1);
      const accountLoginBinding=typeof accountLoginGuard==='function'?accountLoginGuard(e):null;
      const loginEntryBinding=loginEntryNavigation(e);
      s.refs.set(ref, { e, signature: signature(e), accountLoginBinding,loginEntryBinding,formSnapshot:formSnapshot(e) });
      const item = {
        ref,
        tag: e.tagName.toLowerCase(),
        type: e.type || role(e),
        role: role(e),
        name: name(e),
        disabled: disabled(e),
        checked: ["checkbox", "radio", "switch"].includes(role(e))
          ? (e.checked ?? e.getAttribute("aria-checked") === "true")
          : null,
        selected:
          e.getAttribute("aria-selected") === null
            ? null
            : e.getAttribute("aria-selected") === "true",
        hidden: !visible(e),
        sensitive: sensitive(e),
        selector: e.id ? "#" + CSS.escape(e.id) : null,
      };
      if(!item.sensitive){const diagnostics=controlDiagnostics(e);if(diagnostics)item.controlDiagnostics=diagnostics;}
      if(passwordNavigation(e)) {item.credentialNavigation=true;item.hasValue=!!e.value;}
      if(e.type==='password')item.hasValue=!!e.value;
      if(location.protocol==='chrome-extension:'&&e.tagName==='BUTTON'&&
        ['confirmation-submit-button','confirm-footer-button','confirm-btn'].includes(e.getAttribute('data-testid')))item.walletRequestSubmit=true;
      if(accountLoginBinding)item.accountLoginSubmit=true;
      if(ordinaryLoginAction(e))item.ordinaryLoginAction=true;
      if(loginEntryBinding)item.loginEntryNavigation=loginEntryBinding.marker;
      if(ordinaryLoginField(e))item.ordinaryLoginField=true;
      if(location.protocol==='chrome-extension:'&&e.tagName==='BUTTON'&&e.getAttribute('data-testid')==='unlock-submit'&&
        [...query('input[data-testid="unlock-password"],input#password')].some(p=>p.type==='password'&&visible(p)))item.walletUnlockSubmit=true;
      if (
        !sensitive(e) &&
        ["INPUT", "TEXTAREA", "SELECT"].includes(e.tagName) &&
        !file
      )
        item.value = String(e.value || "").slice(0, 1000);
      if (e.tagName === "SELECT")
        item.options = [...e.options].slice(0, 60).map((o) => ({
          label: o.label,
          value: o.value,
          disabled: o.disabled,
          selected: o.selected,
        }));
      elements.push(item);
    }
    const text =
      input.mode === "elements"
        ? ""
        : readText(root).slice(
            0,
            Math.max(200, Math.min(12000, input.maxText || 6000)),
          );
    const alerts = [
      ...query(
        "[role=alert],.error,.error-message,[data-error]",
      ),
    ]
      .filter(visible)
      .map((e) => clean(readText(e)))
      .filter(Boolean)
      // Some wallet-login libraries announce the site title through role=alert.
      // Keep actual error titles and all other alerts; an accessibility title
      // alone is not a failed business operation and must not trigger a retry.
      .filter(text=>text!==clean(document.title)||/error|fail|forbidden|denied|invalid|错误|失败|拒绝|无效/i.test(text))
      .slice(0, 8);
    const dialogs = [
      ...query(
        "dialog[open],[role=dialog],[aria-modal=true]",
      ),
    ]
      .filter(visible)
      .map((e) => ({ type: "dom", text: clean(readText(e)).slice(0, 1200) }))
      .slice(0, 4);
    const check = input.loginCheck || {};
    let login = "unknown",
      accountHint = null;
    const one = (sel) => {
      try {
        const a = sel ? query(sel) : [];
        return a.length === 1 ? a[0] : null;
      } catch {
        return null;
      }
    };
    if (check.loggedOutSelector && visible(one(check.loggedOutSelector)))
      login = "login_required";
    else if (check.loggedInSelector && visible(one(check.loggedInSelector)))
      login = "authenticated";
    else if (
      [...query("input[type=password]")].some(visible) &&
      [...query("button,[role=button],h1,h2")].some(
        (e) =>
          visible(e) &&
          /^(?:登录|登入|解锁|解锁并登录|sign in|log in|unlock|unlock and sign in)$/i.test(
            clean(readText(e)),
          ),
      )
    )
      login = "login_required";
    const account = one(check.accountSelector);
    if (
      account &&
      visible(account) &&
      !sensitive(account) &&
      !query("input[type=password]", account).length
    )
      accountHint = clean(readText(account) || account.value).slice(0, 120);
    const frames = [...query("iframe")]
      .filter(visible)
      .slice(0, 15)
      .map((e) => ({
        title: e.title || "嵌入页面",
        src: e.src,
        requiresFrameAdapter: true,
      }));
    flush();
    return {
      title: document.title,
      text,
      elements,
      alerts,
      dialogs,
      frames,
      loading:
        document.readyState !== "complete" ||
        !![
          ...query(
            "[aria-busy=true],[role=progressbar],progress",
          ),
        ].find(
          (e) => visible(e) && (e.tagName !== "PROGRESS" || e.value < e.max),
        ),
      documentId: s.doc,
      revision: s.revision,
      revisionChanges: s.lastChanges || [],
      login,
      accountHint,
      scroll: {
        x: scrollX,
        y: scrollY,
        width: innerWidth,
        height: innerHeight,
        documentHeight: document.documentElement.scrollHeight,
      },
    };
  }
  if (input.kind === "condition") {
    const c = input.condition || {},
      e = resolve(c.target || c),
      errors = [
        ...query(
          "[role=alert],.error,.error-message,[data-error]",
        ),
      ]
        .filter(visible)
        .map((x) => clean(readText(x)))
        .filter(Boolean)
        .filter(text=>text!==clean(document.title)||/error|fail|forbidden|denied|invalid|错误|失败|拒绝|无效/i.test(text));
    let matched = false;
    if (c.state === "text")
      matched = !!e && visible(e) && readText(e).includes(c.text || "");
    else if (c.state === "enabled") matched = visible(e) && !disabled(e);
    else if (c.state === "hidden") matched = !visible(e);
    else if (c.state === "checked")
      matched =
        visible(e) &&
        !!(e.checked || e.getAttribute("aria-checked") === "true");
    else if (c.state === "value")
      matched = visible(e) && !sensitive(e) && e.value === c.value;
    else if (c.state === "url") matched = location.href.includes(c.text || "");
    else matched = visible(e);
    if (e && !s.nodeTokens.has(e)) s.nodeTokens.set(e, ++s.nodeSerial);
    return {
      matched,
      errors,
      url: location.href,
      revision: s.revision,
      documentId: s.doc,
      targetToken: e ? s.nodeTokens.get(e) : null,
      targetMutation: e ? s.nodeMutations.get(e) || 0 : 0,
    };
  }
  if (
    !s.id ||
    s.id !== input.observationId ||
    s.url !== location.href ||
    s.doc !== input.documentId ||
    s.revision !== input.revision
  )
    return fail("STALE_OBSERVATION", "页面已经变化，需要重新读取页面");
  if (
    query("dialog[open],[aria-modal=true],[role=dialog]").some(visible) &&
    input.dialogCount === 0
  )
    return fail("STALE_OBSERVATION", "出现了新弹窗，需要重新读取页面");
  const a = input.action;
  if (a === "scroll") {
    const targeted =
        input.target?.ref ||
        input.target?.selector ||
        input.target?.name ||
        input.ref,
      container = targeted ? resolve(input.target || { ref: input.ref }) : null;
    if (targeted && !container)
      return fail("STALE_OBSERVATION", "滚动区域已变化，需要重新读取页面");
    if (container && !visible(container))
      return fail("ELEMENT_OBSCURED", "滚动区域不可见");
    const options = {
      top: Math.max(-3000, Math.min(3000, Number(input.value) || 0)),
      left: 0,
      behavior: "instant",
    };
    if (container) container.scrollBy(options);
    else window.scrollBy(options);
    return {
      applied: true,
      scroll: {
        top: container ? container.scrollTop : scrollY,
        left: container ? container.scrollLeft : scrollX,
      },
    };
  }
  const e = resolve(input.target || { ref: input.ref });
  if (!e)
    return fail("STALE_OBSERVATION", "控件已失效或不唯一，需要重新读取页面");
  if (disabled(e)) return fail("ELEMENT_DISABLED", "目标控件暂时不可用");
  const observedEntry=[...s.refs.values()].find(row=>row.e===e)?.loginEntryBinding;
  if(a==='click'&&observedEntry){const current=loginEntryNavigation(e);if(!current||current.form!==observedEntry.form||current.list!==observedEntry.list||current.key!==observedEntry.key)
    return fail('STALE_OBSERVATION','登录入口导航或表单上下文已变化，未执行');}
  const observedForm=[...s.refs.values()].find(row=>row.e===e)?.formSnapshot;
  if(a==='click'&&observedForm){const currentForm=formSnapshot(e);if(!currentForm||currentForm.form!==observedForm.form||currentForm.key!==observedForm.key)
    return fail('STALE_OBSERVATION','账户、控件或表单已变化，请重新读取后再操作');}
  if (!visible(e) && !(a === "file" && e.type === "file"))
    return fail("STALE_OBSERVATION", "目标控件不再可见，需要重新读取页面");
  // Legacy role=dialog remains exclusive unless explicitly nonmodal. Choose
  // ownership using composed containment and the browser's painted hit order,
  // never query order or a z-index number (which ignores stacking contexts).
  const modals = query('dialog[open],[aria-modal=true],[role=dialog]').filter(m => {
    if (!visible(m) || m.getAttribute('aria-modal') === 'false') return false;
    for (let n = m; n; n = parent(n)) if (n.getAttribute?.('aria-hidden') === 'true') return false;
    return true;
  });
  if (modals.length) {
    // ARIA popups can be portalled to body while their expanded control lives
    // inside a modal. Require one explicit, root-local ownership relationship.
    // The normal modal stacking and painted target checks still apply below.
    const option = closest(e, '[role=option],[role=menuitem],[role=menuitemradio],[role=menuitemcheckbox]');
    const popup = option && closest(option, '[role=listbox],[role=menu]');
    const controllers = popup?.id && visible(popup)
      ? query('[aria-expanded=true][aria-controls],[aria-expanded=true][aria-owns]').filter(control => {
          if (!visible(control) || disabled(control) || !control.matches('[role=combobox],button,[role=button]')) return false;
          const ids = [control.getAttribute('aria-controls'), control.getAttribute('aria-owns')].filter(Boolean).join(' ').split(/\s+/);
          const root = control.getRootNode();
          return ids.includes(popup.id) && root === popup.getRootNode() &&
            root.querySelectorAll('#' + CSS.escape(popup.id)).length === 1;
        })
      : [];
    const scopeTarget = controllers.length === 1 ? controllers[0] : e;
    const owners = modals.filter(m => contains(m, e) || contains(m, scopeTarget));
    const owner = owners.find(m => !owners.some(other => other !== m && contains(m, other)));
    if (!owner || modals.length > 16)
      return fail('DIALOG_BLOCKING', '请先处理当前弹窗内的控件');
    const paintedStack = (x, y, root = document, seen = new Set()) => {
      const stack = [];
      for (const hit of root.elementsFromPoint(x, y)) {
        if (seen.has(hit)) continue;
        seen.add(hit);
        if (hit.shadowRoot) stack.push(...paintedStack(x, y, hit.shadowRoot, seen));
        stack.push(hit);
      }
      return stack;
    };
    // Hit samples alone cannot order a non-stacking portal shell: a child
    // card can escape it and paint above a different modal between samples.
    // Require independently atomic stacking groups before comparing hits.
    // These are sufficient conditions, not a complete CSS-context classifier;
    // unsupported/combined groups remain unknown rather than gaining access.
    const stackingGroup = modal => {
      for (let n = modal; n; n = parent(n)) {
        const style = getComputedStyle(n);
        if (n.matches(':modal')) return n;
        if (style.display === 'contents' || !n.getClientRects().length) continue;
        if (['fixed','sticky'].includes(style.position) ||
          style.position !== 'static' && style.zIndex !== 'auto' || style.isolation === 'isolate') return n;
      }
      return null;
    };
    for (const other of modals) {
      if (other === owner || contains(other, owner)) continue;
      if (contains(owner, other))
        return fail('DIALOG_BLOCKING', '请先处理内层弹窗内的控件');
      const ownGroup = stackingGroup(owner), otherGroup = stackingGroup(other);
      if (!ownGroup || !otherGroup || contains(ownGroup, otherGroup) || contains(otherGroup, ownGroup))
        return fail('DIALOG_BLOCKING', '弹窗外壳与子内容可能交错，无法核实独立层级，请先处理或关闭上层弹窗');
      const a = owner.getBoundingClientRect(), b = other.getBoundingClientRect();
      const left = Math.max(0, a.left, b.left), right = Math.min(innerWidth, a.right, b.right);
      const top = Math.max(0, a.top, b.top), bottom = Math.min(innerHeight, a.bottom, b.bottom);
      let inFront = false;
      if (right > left && bottom > top) {
        for (const fx of [0.1, 0.5, 0.9]) for (const fy of [0.1, 0.5, 0.9]) {
          const stack = paintedStack(left + (right - left) * fx, top + (bottom - top) * fy);
          const ownIndex = stack.findIndex(hit => contains(ownGroup, hit));
          const otherIndex = stack.findIndex(hit => contains(otherGroup, hit));
          if (ownIndex >= 0 && otherIndex >= 0) {
            if (otherIndex < ownIndex)
              return fail('DIALOG_BLOCKING', '请先处理上层弹窗内的控件');
            inFront = true;
          } else if (owner.matches(':modal') && other.matches(':modal') && ownIndex >= 0) {
            // Native modal top-layer inertness removes the lower dialog from
            // hit testing; the browser still identifies the upper dialog.
            inFront = true;
          }
        }
      }
      if (!inFront)
        return fail('DIALOG_BLOCKING', '无法核实当前弹窗层级，请先处理或关闭遮挡弹窗');
    }
  }
  if (a !== "file") {
    e.scrollIntoView({
      block: "center",
      inline: "nearest",
      behavior: "instant",
    });
    const r = e.getBoundingClientRect(),
      top = deepElementFromPoint(
        Math.max(0, Math.min(innerWidth - 1, r.x + r.width / 2)),
        Math.max(0, Math.min(innerHeight - 1, r.y + r.height / 2)),
      );
    if (top !== e && !contains(e, top))
      return fail(
        "ELEMENT_OBSCURED",
        "目标被其他内容遮挡，请等待或先处理遮挡内容",
      );
  }
  const accountLoginBinding=a==='click'&&typeof accountLoginGuard==='function'?accountLoginGuard(e):null;
  const observedLogin=[...s.refs.values()].find(row=>row.e===e)?.accountLoginBinding;
  if(accountLoginBinding&&observedLogin&&accountLoginBinding!==observedLogin)
    return fail('STALE_OBSERVATION','当前账户已变化，未提交登录');
  const ordinaryAccountLogin=!!accountLoginBinding&&accountLoginBinding===observedLogin;
  const risky = ordinaryAccountLogin?false:guardedRisk(e,true);
  if (risky && !input.approved && ["click", "check", "press"].includes(a))
    return { approval: { name: name(e), action: a, ref: input.ref || null, reason:typeof risky==='string'?risky:'该动作需要核对具体授权范围' } };
  if (a === "click") {
    if(passwordNavigation(e)) {const r=e.getBoundingClientRect();return {nativeClick:{x:r.x+r.width/2,y:r.y+r.height/2},credentialNavigation:true};}
    if (e.type === "file" && !input.fileChooser)
      return fail(
        "FILE_CHOOSER_REQUIRED",
        "请使用 upload 文件接口，不打开本机文件对话框",
      );
    if(ordinaryAccountLogin){
      const submitted=s.accountLoginSubmissions||=(new Set());
      if(submitted.has(accountLoginBinding))return fail('AUTHORIZATION_REQUIRED','本页已提交过该账户登录，请核对实际结果；未重复提交');
      submitted.add(accountLoginBinding);
    }
    e.click();
    return { applied: true,...(ordinaryAccountLogin?{accountLoginSubmitted:true}:{}) };
  }
  if (a === "file") return { file: true };
  if (a === "check") {
    const v = input.checked === true;
    if (
      !["checkbox", "radio"].includes(e.type) &&
      !["checkbox", "radio", "switch"].includes(role(e))
    )
      return fail("INVALID_ARGUMENT", "目标不是可勾选控件");
    const current = e.checked ?? e.getAttribute("aria-checked") === "true";
    if (current !== v) e.click();
    return {
      applied: true,
      checked: e.checked ?? e.getAttribute("aria-checked") === "true",
    };
  }
  if (a === "select") {
    if(passwordNavigation(e)&&input.value==='chrome-saved')return {nativePasswordSuggestion:true};
    if (
      e.tagName !== "SELECT" ||
      ![...e.options].some(
        (o) => o.value === String(input.value) && !o.disabled,
      )
    )
      return fail("INVALID_ARGUMENT", "选项不存在或不可用");
    e.value = String(input.value);
    e.dispatchEvent(new Event("input", { bubbles: true }));
    e.dispatchEvent(new Event("change", { bubbles: true }));
    return { applied: true };
  }
  if (a === "fill" || a === "secret") {
    if (a === "fill" && sensitive(e))
      return fail("CREDENTIAL_REQUIRED", "敏感字段必须使用本机凭据名称");
    if (
      a === "secret" &&
      input.secretOrigins &&
      !input.secretOrigins.includes(
        location.protocol === "chrome-extension:"
          ? location.protocol + "//" + location.host
          : location.origin,
      )
    )
      return fail("CREDENTIAL_ORIGIN", "该凭据未允许用于这个网站或钱包");
    if (!["INPUT", "TEXTAREA"].includes(e.tagName) && !e.isContentEditable)
      return fail("INVALID_ARGUMENT", "目标不是输入控件");
    if (
      e.readOnly ||
      ["file", "checkbox", "radio", "submit", "button", "hidden"].includes(
        e.type,
      )
    )
      return fail("INVALID_ARGUMENT", "目标不允许填写");
    if (e.isContentEditable) e.textContent = String(input.value || "");
    else
      Object.getOwnPropertyDescriptor(
        e.tagName === "TEXTAREA"
          ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype,
        "value",
      ).set.call(e, String(input.value || ""));
    e.dispatchEvent(
      new InputEvent("input", { bubbles: true, inputType: "insertText" }),
    );
    e.dispatchEvent(new Event("change", { bubbles: true }));
    return { applied: true };
  }
  if (a === "press") {
    const savedPasswordNavigation=passwordNavigation(e)&&['ArrowDown','ArrowUp','Tab','Escape'].includes(input.value);
    if ((e.type === "password" || sensitive(e))&&!savedPasswordNavigation)
      return fail("CREDENTIAL_REQUIRED", "敏感控件不接受普通按键");
    e.focus({ preventScroll: true });
    return { press: true,...(savedPasswordNavigation?{credentialNavigation:true}:{}) };
  }
  return fail("INVALID_ARGUMENT", "动作不受支持");
}
module.exports = { agentDOM };
