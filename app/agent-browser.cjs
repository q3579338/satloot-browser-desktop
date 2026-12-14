const crypto = require("node:crypto"),
  fs = require("node:fs"),
  path = require("node:path");
const {
  walletSecretOrigins,
  isRecoveryPage,
} = require("./credential-origins.cjs");
const { agentDOM } = require("./agent-dom.cjs");
const {
  createAgentState,
  failure,
  safeUrl,
  scrubText,
} = require("./agent-state.cjs");
const { createAgentFiles } = require("./agent-files.cjs");
const { nativeDialogRisk, riskyElement, passwordNavigationRequest, passwordSuggestionClickRequest, passwordSuggestionSelectRequest, accountLoginSubmitRequest, ordinaryLoginRequest } = require("./agent-policy.cjs");
const { quipForm, quipAccountLoginTarget } = require('./quip-account-login.cjs');
const { withDialogBoundary } = require("./agent-dialog.cjs");
const { freshCondition } = require("./agent-conditions.cjs");
const { createPageCommandScheduler, needsIdentityLane, needsIdentitySession } = require("./page-command-scheduler.cjs");
const { credentialWallets } = require("./credential-wallet.cjs");
const { isBackgroundExtensionUrl } = require("./extension-pages.cjs");
const METHODS = [
  "tabs",
  "close_tab",
  "navigate",
  "inspect",
  "act",
  "release",
  "disconnect",
  "tasks",
  "start_task",
  "resume_task",
  "bind_tab",
  "batch",
  "wait_for",
  "upload",
  "files",
  "downloads",
  "screenshot",
  "dialog",
  "metrics",
];
function createAgentBrowser({
  context,
  view,
  evaluateDOM,
  getActive,
  profile,
  isRunning,
  onStatus = () => {},
  folder,
  seal = (v) => JSON.stringify(v),
  unseal = (v) => JSON.parse(v),
  state: providedState,
  setInputFiles,
  onFileChooser,
  onChooserChanged,
  evaluateWalletPolicy = null,
  selectSavedPassword = null,
  beforeWrite = async () => {},
  selectPage = async () => {},
  resumeHumanControl = null,
}) {
  const state =
      providedState || createAgentState({ folder, seal, unseal, profile }),
    observations = new Map(),
    legacy = new Map(),
    failures = new Map(),
    approvals = new Map();
  const scheduler = createPageCommandScheduler();
  const requests = new Map();
  const detachedOwners = new Set();
  let stopGeneration = 0, humanPaused = false;
  const pausedGroups = new Set();
  const explicitPausedGroups = new Set(), humanPausedGroups = new Set();
  const humanResumedGroups = new Set();
  const blockedByHuman = taskId => humanPaused && !humanResumedGroups.has(taskId);
  const stopped = call => call.cancelled || call.generation !== stopGeneration;
  function remaining(call, limit = 20000) {
    if (stopped(call)) throw failure('REQUEST_CANCELLED', '本次调用已取消；已发送的动作需要核对实际状态');
    if (!call.allowPausedRelease && pausedGroups.has(call.taskId || call.working?.id)) throw failure('HUMAN_CONTROL', '你正在操作此任务组；其他任务组继续，恢复后请重新读取页面');
    const ms = call.deadlineAt - Date.now();
    if (ms < 100) throw failure('COMMAND_EXPIRED', '排队或执行已超过本次期限，未继续发送操作；请重新读取页面');
    return Math.min(limit, ms);
  }
  const files = folder
    ? createAgentFiles({ folder, context, view, state, onFileChooser, onChooserChanged })
    : null;
  files?.init().catch(() => {});
  const tabCleanup=require('./tab-cleanup.cjs').createTabCleanup({context,view,state,getActive,beforeWrite,
    probe:p=>dom(p,{kind:'close_probe'}),
    walletPending:async task=>!!(await pendingWallet(task))});
  function createdPage(t,p){t.createdPageIds=[...new Set([...(t.createdPageIds||[]),view.id(p)])];state.persist();}
  const siteKey = value => {try {const u=new URL(value);return /^https?:$/.test(u.protocol)?'site:'+u.origin:null;}catch{return null;}};
  const isWalletPage = p => credentialWallets(profile).some(e=>p?.url().startsWith('chrome-extension://'+e.chromeId+'/'));
  async function pendingWallet(task) {
    // Chrome exposes wallet offscreen/background documents alongside UI tabs.
    // The native registry excludes these service documents too: they cannot
    // render a request, and lack the UI state hook used by this diagnostic.
    const pages=context.pages().filter(p=>!p.isClosed()&&isWalletPage(p)&&!isBackgroundExtensionUrl(p.url(),profile));
    let unknown=null;
    for(const page of pages){
      let d;
      if(typeof evaluateWalletPolicy?.diagnose!=='function')d={code:'WALLET_DIAGNOSTIC_UNAVAILABLE'};
      else try{d=await evaluateWalletPolicy.diagnose({task:state.publicTask(task),page});}catch{d={code:'WALLET_STATE_UNAVAILABLE'};}
      if(d?.hasPending===false&&d.complete===true)continue;
      const url=new URL(page.url());
      const block={code:d?.hasPending===true?'WALLET_PENDING':'WALLET_STATE_UNKNOWN',walletCheck:{
        pageId:view.id(page),extensionId:url.host,pathname:url.pathname,
        diagnosticCode:/^[A-Z0-9_]{1,80}$/.test(d?.code||'')?d.code:'WALLET_STATE_UNAVAILABLE',
        hasPending:d?.hasPending===true?true:null,pendingCount:Number.isSafeInteger(d?.pendingCount)&&d.pendingCount>=0?d.pendingCount:null,
        complete:d?.complete===true}};
      if(d?.hasPending===true)return block;
      unknown||=block;
    }
    return unknown;
  }
  async function assertWalletReady(task,{releasing=false}={}) {
    const block=await pendingWallet(task);if(!block)return;
    throw failure(block.code,block.code==='WALLET_PENDING'
      ?'钱包确有待处理请求；请先核对原请求，其他页面组可以继续'
      :'钱包确认页面的状态暂不可核实，未认定存在待签请求；请读取所列钱包页面诊断',{
        resourceKey:'identity',taskId:task.id,walletCheck:block.walletCheck,
        nextStep:releasing?'已保留任务组和钱包占用；读取所列页面，核对请求处理结果后再释放'
          :'读取所列钱包页面并核对 diagnosticCode；未发送本次操作，也不会重新发送旧请求'});
  }
  async function guardGroup(t,p,method,input,call) {
    remaining(call);state.requireOwner(t,call.owner);
    // Invalid or cross-group observations cannot reserve a wallet/site lane.
    const old=['act','batch','upload'].includes(method)?oldObservation(input,t):observations.get(input.observationId);
    const writes=!['inspect','screenshot','files','downloads','wait_for'].includes(method);
    const keys=[...new Set([siteKey(p?.url()),siteKey(input.url)].filter(Boolean))];
    // A sign-in/out changes shared cookies; reads and writes at that site wait
    // for its owning group. Other sites and pages remain independent.
    for(const key of keys){const holder=state.queue.resourceOwner(key);if(holder&&holder.taskId!==t.id){
      // A reader must not reserve a site lock, or it could later hold the site
      // while waiting for the wallet and deadlock the wallet's next owner.
      t.waitingFor='resource:'+key;state.persist();
      throw failure('TASK_RESOURCE_BUSY','同一网站的登录状态正在被另一任务组更改，请等待完成后重新读取', {resourceKey:key,holder,holderTaskId:holder.taskId,holderGroupId:holder.groupId,holderName:holder.name});
    }}
    if(t.waitingFor?.startsWith('resource:site:')){t.waitingFor=null;state.persist();}
    if(!writes)return;
    await beforeWrite(p);
    const identity=needsIdentitySession(method,input,p?.url(),old?.elements)
      || ['start_task','bind_tab','navigate'].includes(method)&&/^chrome-extension:/.test(input.url||'');
    if(!identity)return;
    const holder=state.queue.resourceOwner('identity');
    const unlockOnly=method==='act'&&old?.login==='login_required'&&(walletUnlockAction(input,p)||walletUnlockSecret(input,p,old));
    if(!holder&&!unlockOnly)await assertWalletReady(t);
    remaining(call);state.queue.acquireResource(t,call.owner,'identity');
    if(/^https?:/.test(p?.url()||''))t.walletReturnPageId=view.id(p);
    for(const key of keys)state.queue.acquireResource(t,call.owner,key);
  }
  const stacks = new WeakMap();
  const stage = async (stats, key, fn) => {
    const stack = stacks.get(stats) || [];
    stacks.set(stats, stack);
    const frame = { start: performance.now(), children: 0 };
    stack.push(frame);
    try {
      return await fn();
    } finally {
      const elapsed = performance.now() - frame.start;
      stack.pop();
      stats[key] =
        (stats[key] || 0) + Math.round(Math.max(0, elapsed - frame.children));
      if (stack.length) stack[stack.length - 1].children += elapsed;
    }
  };
  function notify() {
    const active = state.data.tasks.filter((t) => state.queue.pending(t));
    onStatus(
      active.length
        ? {
            status: "running",
            label: active.length > 1 ? `${active.length} 个任务组 · 独立页面并行，钱包排队` : '当前任务组正在执行',
            tasks: active.map((t) => ({
              id: t.id,
              groupId: t.id,
              name: t.name,
              pageId: t.pageId,
              leaseUntil: t.leaseUntil,
              ...state.queue.status(t),
              pageIds:t.pageIds || [],
              humanPaused: !!t.humanPaused,
              lastOperation: state.data.events.filter(e=>e.taskId===t.id).at(-1) || null,
            })),
            pendingApprovals: [...approvals.values()]
              .filter((a) => !a.approved)
              .map(({ id, taskId, name, action, pageId, reason, walletSummary }) => ({
                id,
                taskId,
                name,
                action,
                pageId,
                reason,
                walletSummary,
              })),
          }
        : null,
    );
  }
  function queuedResult(t) {
    notify();
    return {ok:true,taskId:t.id,task:state.publicTask(t),...state.queue.status(t),
      nextStep:'目标页面仍由另一任务组使用；可等页面释放后 resume_task。独立任务请用 newTab 创建自己的页面。尚未发送导航或点击。',
      connection:{browserConnected:true,pageOpened:false,operationConfirmed:false}};
  }
  async function bindTaskPage(page) {
    if(isBackgroundExtensionUrl(page.url(),profile))return;
    const opener = await page.opener?.().catch(()=>null);
    const origin = page.url().split('/').slice(0,3).join('/');
    const wallet = credentialWallets(profile).some(e=>origin==='chrome-extension://'+e.chromeId);
    const identity = state.queue.resourceOwner('identity');
    const task = wallet ? state.data.tasks.find(t=>t.id===identity?.taskId) : opener && state.pageOwner(view.id(opener));
    if (task && state.alive(task) && task.status!=='ready') {
      view.pageAdded(page);state.bindObservedPage(task,task.owner,view.id(page));notify();
    }
  }
  const taskPageAdded=page=>{
    bindTaskPage(page).catch(()=>{});
    // Extension notifications may be announced as about:blank before their
    // first navigation. Attribute metadata when their real origin arrives.
    const navigated=()=>{if(!state.pageOwner(view.id(page)))bindTaskPage(page).catch(()=>{});};
    page.on?.('framenavigated',navigated);
    page.once?.('close',()=>page.off?.('framenavigated',navigated));
  };
  context.on?.('page',taskPageAdded);
  function target(id) {
    const p = id ? view.getPage(id) : getActive();
    if (!p || p.isClosed())
      throw failure("TAB_CLOSED", "目标标签已关闭", {
        nextStep: "核对任务后使用 bind_tab 新建标签",
      });
    return p;
  }
  const dom = (p, input) =>
    evaluateDOM(
      `(()=>{const quipForm=${quipForm.toString()};return (${agentDOM.toString()})(${JSON.stringify(input)},${isRecoveryPage.toString()},${riskyElement.toString()},${quipAccountLoginTarget.toString()});})()`,
      p,
    ).then((v) => {
      if (v?.failure) throw failure(v.failure.code, v.failure.message);
      return v;
    });
  function safeNavigation(url) {
    let u;
    try {
      u = new URL(url);
    } catch {
      throw failure("INVALID_ARGUMENT", "网址格式不正确");
    }
    if (
      u.username ||
      u.password ||
      !(
        ["http:", "https:"].includes(u.protocol) ||
        (u.protocol === "chrome-extension:" &&
          [...profile.extensions, ...credentialWallets(profile)].some((e) => e.enabled && e.chromeId === u.host))
      )
    )
      throw failure("INVALID_ARGUMENT", "只允许网页或当前环境启用的扩展");
    return u.href;
  }
  function tFor(input, owner, meta) {
    if (input.taskId) {
      const t = state.task(input.taskId, meta.projectId);
      return state.requireOwner(t, owner);
    }
    const key = owner + "|" + meta.projectId;
    let t = legacy.get(key);
    if (!t) {
      const existing = state.data.tasks.filter(
        (t) =>
          t.owner === owner &&
          state.alive(t) &&
          t.projectId === meta.projectId &&
          (!input.pageId || t.pageId === input.pageId),
      );
      if (existing.length > 1)
        throw failure("TASK_AMBIGUOUS", "当前连接有多个任务，请提供 taskId");
      t =
        existing[0] ||
        state.start({
          owner,
          projectId: meta.projectId,
          pageId: view.id(target(input.pageId)),
          name: "Codex 当前任务",
        });
      legacy.set(key, t);
    }
    return state.requireOwner(t, owner);
  }
  const scrub = (v, secrets, key) =>
    typeof v === "string"
      ? ["id", "approvalId", "sha256", "evidence"].includes(key) &&
        /^[a-f\d]{64}$/i.test(v)
        ? v
        : ["url", "src", "href"].includes(key)
          ? safeUrl(v)
          : scrubText(v, secrets)
      : Array.isArray(v)
        ? v.map((x) => scrub(x, secrets))
        : v && typeof v === "object"
          ? Object.fromEntries(
              Object.entries(v).map(([k, x]) => [k, scrub(x, secrets, k)]),
            )
          : v;
  async function inspect(p, t, input, secrets, stats) {
    return stage(stats, "read", async () => {
      const pageId = view.id(p),
        epoch = view.epoch(p),
        observationId = crypto.randomUUID(),
        url = p.url(),
        dialog = view.dialog?.(p);
      const result = dialog
        ? {
            title: p.__satlootTitle || "",
            text: "网页弹窗阻止继续操作，请处理弹窗后重新读取。",
            elements: [],
            alerts: [],
            dialogs: [dialog],
            loading: false,
            documentId: "dialog",
            revision: 0,
            login: "unknown",
            accountHint: null,
          }
        : await dom(p, {
            kind: "inspect",
            observationId,
            documentId: crypto.randomUUID(),
            region: input.region,
            mode: input.mode,
            maxText: input.maxText,
            loginCheck: t?.loginCheck,
          });
      observations.set(observationId, {
        observationId,
        p,
        pageId,
        epoch,
        url,
        documentId: result.documentId,
        revision: result.revision,
        dialogCount: result.dialogs.length,
        taskId: t?.id,
        elements: result.elements,
        login: result.login,
      });
      const pageObservations = [...observations.values()].filter(item => item.pageId === pageId);
      for (const item of pageObservations.slice(0, -16)) observations.delete(item.observationId);
      if (observations.size > 1600) observations.delete(observations.keys().next().value);
      const connection = {
        browserConnected: !p.isClosed(),
        pageOpened: !p.isClosed(),
        login: result.login,
        accountHint: result.accountHint || null,
        operationConfirmed: null,
      };
      const out = {
        ok: true,
        taskId: t?.id || null,
        observationId,
        pageId,
        epoch,
        url: safeUrl(url),
        pageVersion: result.documentId + ":" + result.revision,
        ...result,
        connection,
        fileChooserPending: files?.hasPending(p) || false,
      };
      delete out.login;
      delete out.accountHint;
      // Additive metadata works with old MCP clients. Request contents stay
      // inside the trusted wallet adapter, never in a diagnostic response.
      if(t&&typeof evaluateWalletPolicy?.diagnose==='function')out.walletDiagnostic=await evaluateWalletPolicy.diagnose({task:state.publicTask(t),page:p});
      if(t&&/^https?:/.test(p.url())&&typeof evaluateWalletPolicy?.discover==='function'){
        const identity=state.queue.resourceOwner('identity');
        if(identity&&identity.taskId!==t.id)out.walletFlow={state:'busy',resourceKey:'identity',holderTaskId:identity.taskId,nextStep:'共享钱包由另一任务组占用，未读取其请求或取得操作权'};
        else{
          const sourceUrl=p.url(),sourceOwner=t.owner,identityTask=identity?.taskId||null;
          const accessible=(t.pageIds||[]).filter(id=>{const holder=state.pageOwner(id);return !holder||holder.id===t.id;});
          const discovery=await evaluateWalletPolicy.discover({task:{...state.publicTask(t),pageIds:accessible},page:p});
          const changed=t.owner!==sourceOwner||!state.alive(t)||t.humanPaused||blockedByHuman(t.id)||p.isClosed()||p.url()!==sourceUrl||state.pageOwner(pageId)?.id!==t.id||(state.queue.resourceOwner('identity')?.taskId||null)!==identityTask||
            (discovery?.candidates||[]).some(c=>!(t.pageIds||[]).includes(view.id(c.page))||state.pageOwner(view.id(c.page))?.id!==t.id||c.page.isClosed()||!isWalletPage(c.page));
          const candidates=changed?[]:(discovery?.candidates||[]).filter(c=>(t.pageIds||[]).includes(view.id(c.page))&&state.pageOwner(view.id(c.page))?.id===t.id&&!c.page.isClosed()&&isWalletPage(c.page));
          const actionable=candidates.filter(c=>c.diagnostic.pendingCount===1&&c.diagnostic.complete===true&&c.diagnostic.confirmationControl);
          const unique=actionable.length===1?actionable[0]:candidates.length===1?candidates[0]:null;
          out.walletFlow={state:changed?'context-changed':discovery?.state||'unavailable',sourceOrigin:new URL(sourceUrl).origin};
          if(candidates.some(c=>c.diagnostic.pendingCount!==1||c.diagnostic.complete!==true)||actionable.length>1||!unique&&candidates.length)out.walletFlow.state='ambiguous';
          else if(unique){const d=unique.diagnostic,r=d.requests[0];out.walletFlow={...out.walletFlow,state:d.locked?'locked':d.confirmationControl?'request-ready':'request-ui-unavailable',pageId:view.id(unique.page),requestId:r.requestId,kind:r.kind,policy:d.policy||null,identityHeld:identity?.taskId===t.id,
            nextAction:{tool:'read_page',arguments:{profileId:profile.id,taskId:t.id,pageId:view.id(unique.page),region:'',mode:'page',maxText:3000}}};}
          if(!out.walletFlow.nextAction)out.walletFlow.reason={ambiguous:'待签请求或可操作钱包界面不唯一，未选择目标',unavailable:'本任务钱包状态暂不可核实，不能认定没有待签','origin-mismatch':'本任务钱包请求没有精确匹配当前网站来源','no-matching-request':'已读本任务钱包界面，当前没有匹配此网站的请求','no-bound-wallet':'当前任务没有已绑定的钱包界面，未读取其他任务的钱包','context-changed':'读取期间任务、来源、人工控制或共享钱包归属发生变化，未给出后续操作'}[out.walletFlow.state]||'请重新读取本任务的钱包状态';
        }
      }
      if(t&&isWalletPage(p)){
        const passwords=out.elements.filter(e=>e.type==='password'),unlock=out.elements.filter(e=>e.walletUnlockSubmit===true);
        if(passwords.length===1&&unlock.length===1){
          const provider=credentialWallets(profile).find(e=>p.url().startsWith('chrome-extension://'+e.chromeId+'/'))?.provider;
          const secretName={metamask:'wallet-password',unisat:'unisat-password',binance:'binance-password'}[provider];
          out.walletStep={state:'locked',credentialAvailable:!!secretName&&typeof secrets[secretName]==='string'&&!!secrets[secretName]};
          if(passwords[0].hasValue&&unlock[0].disabled)out.walletStep={...out.walletStep,state:'unlock-pending',reason:'密码已填写，解锁按钮尚未就绪；重新读取，不重填或重复点击'};
          else if(out.walletStep.credentialAvailable)out.walletStep.nextAction={tool:'perform',arguments:{profileId:profile.id,taskId:t.id,observationId,action:passwords[0].hasValue?'click':'secret',ref:passwords[0].hasValue?unlock[0].ref:passwords[0].ref,...(!passwords[0].hasValue?{secretName}:{})}};
        }else if(out.walletDiagnostic?.confirmationControl){
          const control=out.walletDiagnostic.confirmationControl;
          const rows=out.elements.filter(e=>e.walletRequestSubmit&&e.name===control.name&&!e.disabled);
          out.walletStep={state:out.walletDiagnostic.policy?.decision==='auto'?'confirmable':'review-required',policy:out.walletDiagnostic.policy};
          if(out.walletStep.state==='confirmable'&&rows.length===1)out.walletStep.nextAction={tool:'perform',arguments:{profileId:profile.id,taskId:t.id,observationId,action:'click',ref:rows[0].ref}};
        }
      }
      if (t) {
        if (
          t.loginCheck?.expectedAccount &&
          out.connection.accountHint &&
          out.connection.accountHint !== t.loginCheck.expectedAccount
        )
          throw failure("ACCOUNT_MISMATCH", "当前账号标识与任务预期不同", {
            actualAccount: out.connection.accountHint,
            nextStep: "在本机核对账号后重新绑定任务",
          });
        state.checkpoint(t, out);
      }
      out.evidence = crypto
        .createHash("sha256")
        .update(
          JSON.stringify({
            url: out.url,
            version: out.pageVersion,
            text: out.text,
            elements: out.elements,
            dialogs: out.dialogs,
            alerts: out.alerts,
          }),
        )
        .digest("hex");
      const saved = observations.get(observationId);
      saved.evidence = out.evidence;
      return scrub(out, secrets);
    });
  }
  function oldObservation(input, t) {
    const old = observations.get(input.observationId);
    if (
      !old ||
      old.taskId !== t.id ||
      old.pageId !== t.pageId ||
      old.p.isClosed() ||
      old.p.url() !== old.url ||
      view.epoch(old.p) !== old.epoch
    )
      throw failure("STALE_OBSERVATION", "页面已经变化，需要重新读取页面");
    return old;
  }
  function walletUnlockAction(input, p) {
    if (input.action !== 'click') return false;
    const origin = p.url().split('/').slice(0, 3).join('/');
    if (!credentialWallets(profile).some(e => origin === 'chrome-extension://' + e.chromeId)) return false;
    const old = observations.get(input.observationId);
    if (!old || old.p !== p) return false;
    const ref = input.ref || input.target?.ref;
    const rows = (old.elements || []).filter(e => ref ? e.ref === ref : input.target?.name && e.name === input.target.name);
    return rows.length === 1 && rows[0].role === 'button' && (rows[0].walletUnlockSubmit===true||/^(?:Unlock|解锁|解鎖)$/i.test(rows[0].name));
  }
  function walletUnlockSecret(input,p,old) {
    if(input.action!=='secret'||!isWalletPage(p)||old?.p!==p)return false;
    if(!['wallet-password','unisat-password','binance-password'].includes(input.secretName))return false;
    const origin=p.url().split('/').slice(0,3).join('/');
    if(!walletSecretOrigins(profile,input.secretName)?.includes(origin))return false;
    const ref=input.ref||input.target?.ref;
    const rows=(old.elements||[]).filter(e=>ref?e.ref===ref:input.target?.name&&e.name===input.target.name);
    return rows.length===1&&rows[0].type==='password';
  }
  function walletRequestAction(input,p){
    if(input.action!=='click'||!isWalletPage(p))return false;
    const old=observations.get(input.observationId);if(!old||old.p!==p)return false;
    const ref=input.ref||input.target?.ref;
    const rows=(old.elements||[]).filter(e=>ref?e.ref===ref:input.target?.name&&e.name===input.target.name);
    // This exemption only reaches the trusted request policy. It never marks
    // the action approved or bypasses the wallet's atomic request comparison.
    return rows.length===1&&rows[0].walletRequestSubmit===true;
  }
  async function approvalFor(t, input, old, result, call, owner) {
    if (!result.approval) return result;
    let policy=null;
    const appliedReceipt=receipt=>{
      if(receipt?.applied!==true||receipt?.ok===false)throw failure('WALLET_ACTION_UNCONFIRMED','钱包动作未确认，未记录为拒绝或签名成功');
      const rejecting=receipt.controlIntent==='reject'&&policy.walletSummary?.controlIntent==='reject'&&receipt.rejected===true&&receipt.rejectionDispatched===true;
      const out={...receipt,retryApproved:false,walletAction:{applied:true,requestId:receipt.requestId||null,origin:policy.walletSummary?.origin||null,kind:rejecting?'reject':policy.walletSummary?.kind||null,...(rejecting?{requestKind:policy.walletSummary?.requestKind||null,outcome:'rejection-dispatched',rejected:true,rejectionDispatched:true,requestRejected:null,pendingCleared:null,signatureConfirmed:false}:{}),websiteConfirmed:false,replayed:false}};
      try{state.waiting(t,owner,null);}catch(error){out.postApplyStateCode=error.code||'TASK_CHANGED';}
      return out;
    };
    // The trusted policy must compare the exact wallet request and perform the
    // click atomically. Never verify now and click later through a second path.
    if (evaluateWalletPolicy) {
      policy = await evaluateWalletPolicy({task:state.publicTask(t),page:old.p,
        observation:old,action:{...input,deadlineAt:call.deadlineAt},approval:result.approval});
      if (policy?.decision === 'auto' && typeof policy.perform === 'function') {
        const assertActive=()=>{remaining(call);state.requireOwner(t,owner);};
        assertActive();
        await beforeWrite(old.p);const receipt=await policy.perform({deadlineAt:call.deadlineAt,assertActive});
        if(receipt?.applied!==true || receipt?.ok===false)throw failure('WALLET_ACTION_UNCONFIRMED','钱包动作未确认，已停止且不会自动重复提交');
        return appliedReceipt(receipt);
      }
      if(policy && (!policy.fingerprint || typeof policy.perform!=='function')) {
        state.waiting(t,owner,'wallet_confirmation');notify();
        throw failure('AUTHORIZATION_REQUIRED',policy.reason||'无法核实钱包的完整请求，请在本机钱包直接核对处理',
          {reason:policy.reason||null,nextStep:'请在本机钱包直接核对并操作；未提供可复用的自动点击许可'});
      }
    }
    const digest = crypto
      .createHash("sha256")
      .update(
        JSON.stringify({
          taskId: t.id,
          pageId: old.pageId,
          observationId: input.observationId,
          action: input.action,
          ref: input.ref,
          target: input.target,
          value: input.value,
          checked: input.checked,
          walletRequestFingerprint: policy?.fingerprint || null,
        }),
      )
      .digest("hex");
    const a = approvals.get(digest);
    if (a?.approved && a.expires > Date.now()) {
      approvals.delete(digest);
      if(policy){
        const assertActive=()=>{remaining(call);state.requireOwner(t,owner);};
        assertActive();await beforeWrite(old.p);const receipt=await policy.perform({confirmedFingerprint:policy.fingerprint,deadlineAt:call.deadlineAt,assertActive});
        if(receipt?.applied!==true||receipt?.ok===false)throw failure('WALLET_ACTION_UNCONFIRMED','钱包动作未确认，已停止且不会自动重复提交');
        return appliedReceipt(receipt);
      }
      state.waiting(t,t.owner,null);
      return { ...result, retryApproved: true };
    }
    const entry = {
      id: digest,
      taskId: t.id,
      pageId: old.pageId,
      name: result.approval.name,
      reason: policy?.reason || result.approval.reason || '该动作需要核对具体授权范围',
      walletSummary: policy?.walletSummary || null,
      action: input.action,
      expires: Date.now() + 300000,
      approved: false,
    };
    approvals.set(digest, entry);
    state.waiting(t,t.owner,policy?'wallet_confirmation':'action_confirmation');
    notify();
    throw failure("AUTHORIZATION_REQUIRED", "SATLOOT 本机确认：" + entry.reason, {
      approvalId: digest,
      name: entry.name,
      reason: entry.reason,
      walletSummary: entry.walletSummary,
      nextStep: "在 SATLOOT 的 AI 控制面板允许本次操作，再重试相同动作",
    });
  }
  async function apply(t, input, secrets, stats, owner, call) {
    remaining(call);
    state.requireOwner(t, owner);
    const old = oldObservation(input, t),
      p = old.p;
    if (view.dialog?.(p)) throw failure("DIALOG_BLOCKING", "网页弹窗尚未处理");
    // Reject unsupported keys before DOM focus/risk checks can create a local
    // approval for an action which can never execute. Reading uses scroll.
    if(input.action==='press'&&!['Tab','Escape','ArrowDown','ArrowUp','Backspace'].includes(input.value))
      throw failure('UNSUPPORTED_KEY',/^(?:Enter|Return)$/i.test(String(input.value||''))?
        '不支持用 Enter 隐式提交；请使用已识别的具体按钮':
        '不支持此按键；阅读页面请使用 scroll 定位实际滚动区域，不需要为不支持的按键申请放行');
    if (
      input.action === "secret" &&
      !(
        typeof secrets[input.secretName] === "string" &&
        secrets[input.secretName]
      )
    )
      throw failure(
        "CREDENTIAL_REQUIRED",
        "没有找到本机加密凭据，请在程序中保存后再使用",
      );
    if (
      ["fill", "secret"].includes(input.action) &&
      String(
        input.action === "secret"
          ? secrets[input.secretName]
          : input.value || "",
      ).length > 10000
    )
      throw failure("INVALID_ARGUMENT", "输入内容过长");
    const request = {
      kind: "action",
      observationId: input.observationId,
      documentId: old.documentId,
      revision: old.revision,
      dialogCount: old.dialogCount,
      action: input.action,
      target: input.target || { ref: input.ref },
      ref: input.ref,
      value:
        input.action === "secret" ? secrets[input.secretName] : input.value,
      secretOrigins:
        input.action === "secret"
          ? walletSecretOrigins(profile, input.secretName)
          : null,
      checked: input.checked,
      fileChooser: input.fileChooser,
      deadlineAt: call.deadlineAt,
    };
    return stage(stats, "action", async () => {
      await beforeWrite(p);
      let r = await withDialogBoundary(p, () => dom(p, request));
      r = await approvalFor(t, input, old, r, call, owner);
      if (r.retryApproved) {
        remaining(call);state.requireOwner(t,owner);await beforeWrite(p);
        r = await withDialogBoundary(p, () =>
          dom(p, { ...request, approved: true }),
        );
      }
      if(r.nativePasswordSuggestion){
        if(typeof selectSavedPassword!=='function')throw failure('UNSUPPORTED_NATIVE_UI','此连接尚未提供原生密码建议接口，请在本机选择一次；未改用按键试探');
        const guard=async()=>{remaining(call);state.requireOwner(t,owner);await beforeWrite(p);};
        await guard();return {savedPasswordResult:await selectSavedPassword({page:p,guard,deadlineAt:call.deadlineAt})};
      }
      if (r.nativeClick) {
        // A DOM .click() does not invoke Chrome's native password suggestion
        // flow. Use only the validated page coordinates, never the OS cursor.
        remaining(call);state.requireOwner(t,owner);await beforeWrite(p);
        const fresh=await dom(p,request);
        if(!fresh.nativeClick)throw failure('STALE_OBSERVATION','口令控件已变化，未发送浏览器点击');
        await beforeWrite(p);remaining(call);state.requireOwner(t,owner);
        await withDialogBoundary(p,()=>p.mouse.click(fresh.nativeClick.x,fresh.nativeClick.y));
        r={applied:true,credentialNavigation:true};
      }
      if (r.press) {
        remaining(call);state.requireOwner(t,owner);
        await beforeWrite(p);await withDialogBoundary(p, () => p.keyboard.press(input.value));
      }
      if (stopped(call) || !state.alive(t) || t.owner !== owner){
        if(r.walletAction?.applied)return {...r,postApplyStateCode:stopped(call)?'REQUEST_CANCELLED':'TASK_CHANGED'};
        throw failure(
          "TASK_STOPPED",
          "任务已停止；动作可能已发送，请核对页面实际状态",
        );
      }
      if(r.applied===true&&walletUnlockAction(input,p)){
        const site=view.getPage(t.walletReturnPageId||t.entryPageId);
        let origin=null;try{if(site&&!site.isClosed()&&/^https?:/.test(site.url()))origin=new URL(site.url()).origin;}catch{}
        r.walletAction={applied:true,kind:'unlock',origin,unlockedConfirmed:false,websiteConfirmed:false,replayed:false};
      }
      return r;
    });
  }
  async function wait(
    p,
    t,
    condition,
    timeoutMs,
    stats,
    externalError = () => null,
    beforeCondition = null,
    call,
  ) {
    const timeout = Math.max(100, Math.min(remaining(call), Number(timeoutMs) || 10000));
    return stage(stats, "wait", async () => {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        remaining(call);
        if (stopped(call) || !state.alive(t))
          throw failure("TASK_STOPPED", "任务占用已结束");
        const error = externalError();
        if (error) throw failure(error.code, error.message);
        state.claim(t, t.owner);
        if (p.isClosed()) throw failure("TAB_CLOSED", "等待期间标签已关闭");
        if (view.dialog?.(p))
          throw failure("DIALOG_BLOCKING", "等待期间出现网页弹窗");
        const last = await dom(p, { kind: "condition", condition });
        if (last.errors.length)
          throw failure("BUSINESS_ERROR", "网站返回错误", {
            messages: last.errors,
          });
        if (freshCondition(beforeCondition, last))
          return {
            confirmed: true,
            condition,
            elapsedMs: timeout - (end - Date.now()),
          };
        await new Promise((r) => setTimeout(r, 50));
      }
      throw failure("NO_CONFIRMATION", "操作后没有等到指定的成功条件", {
        condition,
        nextStep: "先重新读取页面和错误提示，核对实际结果，避免重复提交",
      });
    });
  }
  async function walletReturn(t,owner,input,secrets,stats,call,receipt,completed,remainingSteps){
    const sites=(t.pageIds||[]).map(id=>view.getPage(id)).filter(page=>{try{return page&&!page.isClosed()&&new URL(page.url()).origin===receipt.origin&&state.pageOwner(view.id(page))?.id===t.id;}catch{return false;}});
    const site=sites.find(page=>view.id(page)===t.walletReturnPageId)||sites.find(page=>view.id(page)===t.entryPageId)||(sites.length===1?sites[0]:null);
    const base={ok:true,taskId:t.id,completed,remaining:remainingSteps,walletAction:{...receipt,websiteConfirmed:false},outcome:{confirmed:false,reason:'钱包已应用此动作；网站登录或连接结果须以发起页新证据为准，未重放操作'},needsRead:true};
    if(!site)return {...base,website:{state:sites.length?'ambiguous':'unavailable'},connection:{browserConnected:true,pageOpened:false,operationConfirmed:false}};
    try{
      remaining(call);state.requireOwner(t,owner);
      if(blockedByHuman(t.id)||t.humanPaused)throw failure('HUMAN_CONTROL','发起页已由本人接手，保持暂停');
      state.claim(t,owner,view.id(site));
      const observed=await inspect(site,t,{maxText:input.maxText||3000},secrets,stats);
      // Inspection itself awaits wallet diagnostics. Recheck ownership and
      // human control after that await before presenting usable next actions.
      remaining(call);state.requireOwner(t,owner);
      return {...observed,...base,needsRead:false,website:{state:'read',pageId:view.id(site),evidence:observed.evidence},connection:{...observed.connection,operationConfirmed:false}};
    }catch(error){return {...base,website:{state:'unavailable',code:error.code||'WEBSITE_READ_UNAVAILABLE'},connection:{browserConnected:true,pageOpened:!site.isClosed(),operationConfirmed:false}};}
  }
  async function execute(method, input, owner, secrets, meta, stats, call) {
    if (!/^[\w-]{1,100}$/.test(owner || ""))
      throw failure("INVALID_ARGUMENT", "执行会话不正确");
    if (!METHODS.includes(method))
      throw failure("INVALID_ARGUMENT", "工具动作不受支持");
    state.expire();
    if (method === "tasks")
      return {
        ok: true,
        profileId: profile.id,
        tasks: state.list(meta.projectId),
        connection: { browserConnected: true },
      };
    if (method === "metrics")
      return {
        ok: true,
        metrics: state.data.projectMetrics[meta.projectId] || {
          calls: 0,
          retries: 0,
          failures: 0,
          screenshots: 0,
          humanInterventions: 0,
          stages: {},
        },
        events: state.data.events
          .filter(
            (e) =>
              e.projectId === meta.projectId ||
              (!e.projectId &&
                state.data.tasks.some(
                  (t) => t.id === e.taskId && t.projectId === meta.projectId,
                )),
          )
          .slice(-50),
      };
    if(method==='disconnect'){
      // Internal EOF cleanup, not a browser tool. In-flight commands have
      // settled; retain every page and wallet reservation for task recovery.
      const tasks=state.queue.disconnect(owner,meta.projectId);
      invalidateGroups(new Set(tasks.map(t=>t.id)));
      for(const [key,t] of legacy)if(tasks.includes(t))legacy.delete(key);
      notify();return {ok:true,detached:tasks.length,pagesPreserved:true,requestsPreserved:true};
    }
    if (method === "release") {
      const tasks = input.taskId
        ? [state.task(input.taskId, meta.projectId)]
        : state.data.tasks.filter(
            (t) => t.owner === owner && t.projectId === meta.projectId,
          );
      const cleanup=[];
      for (const t of tasks){
        if(state.queue.resourceOwner('identity')?.taskId===t.id)await assertWalletReady(t,{releasing:true});
        if(!humanPaused&&!t.humanPaused&&state.alive(t)&&t.owner===owner&&meta.mode!=='readOnly')cleanup.push(await tabCleanup.cleanup(t,owner,()=>{remaining(call);state.requireOwner(t,owner);}));
        state.release(t, owner);pausedGroups.delete(t.id);explicitPausedGroups.delete(t.id);humanPausedGroups.delete(t.id);humanResumedGroups.delete(t.id);
      }
      for (const [k, t] of legacy) if (tasks.includes(t)) legacy.delete(k);
      notify();
      return { ok: true, released: tasks.length, pagesPreserved: !cleanup.some(c=>c.closed>0),cleanup };
    }
    if (method === "tabs")
      return {
        ok: true,
        ...view.state(),
        occupancy: state.list(meta.projectId).filter((t) => t.occupied),
      };
    if (isRunning() && !state.queue.holders().some(t=>t.kind==='recipe'))
      throw failure('ENVIRONMENT_BUSY','环境正在完成独占本机操作，请等待结束');
    let t;
    if (method === "start_task") {
      let p = input.pageId ? target(input.pageId) : null;
      t = state.start({
        owner,
        projectId: meta.projectId,
        pageId: p ? view.id(p) : null,
        name: input.name,
        loginCheck: input.loginCheck,
      });
      call.working = t;
      if (t.status === 'queued') return queuedResult(t);
      remaining(call);
      const current=getActive();
      if (!p && (input.newTab || !current || current.isClosed() || state.pageOwner(view.id(current)))) { p = await context.newPage(); view.pageAdded(p);createdPage(t,p); }
      p ??= target();
      state.claim(t,owner,view.id(p));
      await guardGroup(t,p,'start_task',input,call);
      if (input.url)
        await stage(stats, "navigation", () =>
          p.goto(safeNavigation(input.url), {
            waitUntil: "domcontentloaded",
            timeout: remaining(call),
          }),
        );
      notify();
      return {
        task: state.publicTask(t),
        ...(await inspect(p, t, input, secrets, stats)),
      };
    }
    if (method === "resume_task") {
      t = state.task(input.taskId, meta.projectId);
      if(t.kind==='recipe'&&!t.connectionRecoveryOnly)throw failure('RECIPE_RESTART_REQUIRED','保存的流程需要从流程入口重新运行，恢复任务不会重放流程');
      const prior = t.checkpoint;
      state.claim(t, owner);
      call.working = t;
      if (t.status === 'queued') return queuedResult(t);
      if(t.kind==='recipe'&&t.connectionRecoveryOnly)return {ok:true,taskId:t.id,task:state.publicTask(t),recovered:true,recoveryOnly:true,needsRead:true,replayed:false,
        nextStep:'原流程任务及待确认资源已接回；先重新读取实际页面。人工暂停保持，保存的步骤没有继续或重放'};
      // Queue admission never replays start_task's URL/newTab intent. A task
      // without a page must explicitly bind one after it reaches the head.
      if (!t.pageId || !view.getPage(t.pageId) || view.getPage(t.pageId).isClosed()) return {ok:true,taskId:t.id,task:state.publicTask(t),queued:false,requiresBind:true,
        nextStep:'原任务已恢复，请 bind_tab 选择或新建标签并重新读取；保留原检查点，没有重放导航、点击或签名'};
      const p = target(t.pageId);
      await guardGroup(t,p,'inspect',input,call);
      const result = await inspect(p, t, input, secrets, stats);
      notify();
      return {
        ...result,
        task: state.publicTask(t),
        recovered: true,
        recoveryCheck: {
          urlMatches: !prior || prior.url === result.url,
          accountMatches:
            !prior?.accountHint ||
            prior.accountHint === result.connection.accountHint,
          stateReRead: true,
        },
        requiresReview:
          !!prior &&
          (prior.url !== result.url ||
            (!!prior.accountHint &&
              prior.accountHint !== result.connection.accountHint)),
      };
    }
    t = tFor(input, owner, meta);
    call.working = t;
    notify();
    let p;
    if (method === "bind_tab") {
      const next = input.newTab
        ? await context.newPage()
        : target(input.pageId);
      view.pageAdded(next);if(input.newTab)createdPage(t,next);
      state.claim(t, owner, view.id(next));
      await guardGroup(t,next,'bind_tab',input,call);
      if (input.url)
        await stage(stats, "navigation", () =>
          next.goto(safeNavigation(input.url), {
            waitUntil: "domcontentloaded",
            timeout: remaining(call),
          }),
        );
      notify();
      return inspect(next, t, input, secrets, stats);
    }
    if(method==='close_tab'){
      const old=oldObservation(input,t),page=target(input.pageId);
      if(old.p!==page)throw failure('STALE_OBSERVATION','关闭目标与当前观察不一致');
      await beforeWrite(page);const result=await tabCleanup.close({task:t,page,owner,observation:old,explicit:input.reason==='completed-intermediate',assertActive:()=>{remaining(call);state.requireOwner(t,owner);}});notify();return {ok:true,taskId:t.id,...result};
    }
    p = target(input.pageId || t.pageId);
    if (input.pageId && !(t.pageIds || [t.pageId]).includes(view.id(p)))
      throw failure("TAB_NOT_BOUND", "标签未绑定当前任务，请先 bind_tab");
    if (input.pageId && view.id(p) !== t.pageId) state.claim(t,owner,view.id(p));
    if(['act','batch','upload'].includes(method))oldObservation(input,t);
    if (method === "inspect") { await guardGroup(t,p,method,input,call); return inspect(p, t, input, secrets, stats); }
    if (view.dialog?.(p) && !["dialog", "files", "downloads"].includes(method))
      throw failure("DIALOG_BLOCKING", "请先处理当前网页弹窗", {
        dialog: view.dialog(p),
      });
    const pageObservation=observations.get(input.observationId);
    const pageLogin=pageObservation?.pageId===view.id(p)?pageObservation.login:t.checkpoint?.pageId===view.id(p)?t.checkpoint.login:'unknown';
    if (
      pageLogin === "login_required" &&
      !["navigate", "screenshot", "files", "downloads"].includes(method) &&
      !(method === "act" && (input.action === "secret" || walletUnlockAction(input, p)||walletRequestAction(input,p)||passwordNavigationRequest(input,pageObservation,p.url())||passwordSuggestionClickRequest(input,pageObservation,p.url())||passwordSuggestionSelectRequest(input,pageObservation,p.url())||accountLoginSubmitRequest(input,pageObservation,p.url())||ordinaryLoginRequest(input,pageObservation,p.url())))
    )
      throw failure("LOGIN_EXPIRED", "当前页面需要重新登录", {
        nextStep:
          "可使用已有本机凭据；需要扫码时在 SATLOOT 内部页面完成，再恢复任务；不会切到桌面",
        pageId: t.pageId,
      });
    await guardGroup(t,p,method,input,call);
    if (method === "navigate") {
      const dest = input.newTab ? await context.newPage() : p;
      if (input.newTab) {
        view.pageAdded(dest);createdPage(t,dest);
        state.claim(t, owner, view.id(dest));
      }
      await stage(stats, "navigation", () =>
        dest.goto(safeNavigation(input.url), {
          waitUntil: "domcontentloaded",
          timeout: remaining(call),
        }),
      );
      return inspect(dest, t, input, secrets, stats);
    }
    if (method === "files") return { ok: true, ...files.listFiles() };
    if (method === "downloads") {
      if (
        input.wait &&
        files
          .rows(t)
          .some((x) => x.type === "download" && x.status === "downloading")
      )
        await stage(stats, "download", async () => {
          const end =
            Date.now() + Math.min(20000, Number(input.timeoutMs) || 10000);
          while (
            files
              .rows(t)
              .some(
                (x) => x.type === "download" && x.status === "downloading",
              ) &&
            Date.now() < end
          )
            await new Promise((r) => setTimeout(r, 50));
        });
      return { ok: true, transfers: files.rows(t) };
    }
    if (method === "wait_for") {
      const result = await wait(p, t, input.condition, input.timeoutMs, stats, undefined, null, call);
      return {
        ...(await inspect(p, t, input, secrets, stats)),
        outcome: result,
      };
    }
    if (method === "screenshot") {
      await dom(p, {
        kind: "condition",
        condition: { state: "visible", selector: "body" },
      });
      const dest = path.join(
        folder,
        "AI-Screenshots",
        crypto.randomUUID() + ".png",
      );
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const masks = [
        p.locator(
          'input,textarea,[contenteditable=true]',
        ),
        ...Object.values(secrets)
          .filter((v) => typeof v === "string" && v.length >= 8)
          .map((v) => p.getByText(v, { exact: true })),
      ];
      await stage(stats, "screenshot", () =>
        p.screenshot({
          path: dest,
          fullPage: input.fullPage === true,
          timeout: 10000,
          mask: masks,
        }),
      );
      return {
        ok: true,
        pageId: t.pageId,
        path: dest,
        mimeType: "image/png",
        bytes: fs.statSync(dest).size,
      };
    }
    if (method === "dialog") {
      const d = view.dialog?.(p);
      if (!d || d.id !== input.dialogId)
        throw failure("STALE_OBSERVATION", "弹窗已变化，需要重新读取页面");
      const risk=input.accept===true?nativeDialogRisk(d,p.url()):null;
      if(risk)throw failure("AUTHORIZATION_REQUIRED",risk);
      remaining(call);state.requireOwner(t,owner);
      if(view.dialog?.(p)?.id!==d.id)throw failure("STALE_OBSERVATION","弹窗已变化，需要重新读取页面");
      await view.command("dialog", {
        pageId: t.pageId,
        dialogId: d.id,
        accept: input.accept === true,
        text: "",
      });
      return inspect(p, t, input, secrets, stats);
    }
    if (method === "upload") {
      const old = oldObservation(input, t),
        ref = input.ref || input.target?.ref;
      const beforeCondition = input.wait
        ? await dom(p, { kind: "condition", condition: input.wait })
        : null;
      const transfer = await stage(stats, "upload", () =>
        files.upload(t, p, input.files, {
          choose: async (paths) => {
            remaining(call);state.requireOwner(t,owner);
            const r = await dom(p, {
              kind: "action",
              observationId: input.observationId,
              documentId: old.documentId,
              revision: old.revision,
              dialogCount: old.dialogCount,
              action: "file",
              deadlineAt: call.deadlineAt,
              target: input.target || { ref },
            });
            if (r.file) {
              if (!setInputFiles)
                throw failure(
                  "UNSUPPORTED_BACKGROUND",
                  "此内核未提供文件选择器控制接口",
                );
              remaining(call);state.requireOwner(t,owner);
              await setInputFiles(p, old, input.target || { ref }, paths);
            } else throw failure("FILE_CHOOSER_REQUIRED", "请指定文件输入控件");
          },
          wait: input.wait,
          onProgress: (c, error) =>
            wait(p, t, c, input.timeoutMs, stats, error, beforeCondition, call),
        }),
      );
      return {
        ...(await inspect(p, t, input, secrets, stats)),
        transfer,
        outcome: { confirmed: transfer.confirmed === true },
      };
    }
    if (!["act", "batch"].includes(method))
      throw failure("INVALID_ARGUMENT", "动作不受支持");
    const old = oldObservation(input, t),
      fingerprint = JSON.stringify({
        task: t.id,
        method,
        evidence: old.evidence,
        action: input.action,
        ref: input.ref,
        target: input.target,
        actions: input.actions
          ? crypto
              .createHash("sha256")
              .update(JSON.stringify(input.actions))
              .digest("hex")
          : undefined,
      });
    if ((failures.get(fingerprint) || 0) >= 2)
      throw failure(
        "RETRY_BLOCKED",
        "同一动作连续失败且没有新证据，已停止重试",
        { nextStep: "处理已报告的阻塞或提供新证据后继续" },
      );
    if (failures.get(fingerprint))
      stats.retryCount = (stats.retryCount || 0) + 1;
    const steps = method === "batch" ? input.actions : [input];
    let openedPopup = false;
    const onPopup = () => { openedPopup = true; };
    const beforeCondition = input.wait
      ? await dom(p, { kind: "condition", condition: input.wait })
      : null;
    if (!Array.isArray(steps) || !steps.length || steps.length > 20)
      throw failure("INVALID_ARGUMENT", "批量操作需要 1–20 个已知控件动作");
    let completed = 0,passwordSuggestion=null,walletAction=null;
    p.on?.('popup', onPopup);
    try {
      for (const step of steps) {
        await beforeWrite(p);
        const applied=await apply(
          t,
          { ...step, observationId: input.observationId },
          secrets,
          stats,
          owner,
          call,
        );
        if(applied?.savedPasswordResult)passwordSuggestion=applied.savedPasswordResult;
        completed++;
        if(applied?.walletAction?.applied)walletAction=applied.walletAction;
        if(walletAction?.origin&&(walletAction.kind!=='unlock'||p.isClosed()))return walletReturn(t,owner,input,secrets,stats,call,walletAction,completed,steps.length-completed);
        if (completed < steps.length) {
          const externalChange =
            p.url() !== old.url ||
            view.epoch(p) !== old.epoch ||
            view.dialog?.(p) ||
            openedPopup;
          const check = externalChange
            ? null
            : await dom(p, {
                kind: "condition",
                condition: { state: "visible", selector: "body" },
              });
          if (
            externalChange ||
            check.documentId !== old.documentId ||
            check.revision !== old.revision
          )
            return {
              ...(await inspect(p, t, input, secrets, stats)),
              ok: false,
              code: "PAGE_CHANGED",
              error: "页面发生变化，已停止后续批量动作",
              completed,
              remaining: steps.length - completed,
            };
        }
      }
      let outcome = {
        confirmed: false,
        reason: "动作已发送，尚未提供业务成功条件",
      };
      if (input.wait)
        outcome = await wait(
          p,
          t,
          input.wait,
          input.timeoutMs,
          stats,
          undefined,
          beforeCondition,
          call,
        );
      const obs = await inspect(p, t, input, secrets, stats);
      if (obs.alerts.length)
        throw failure("BUSINESS_ERROR", "网站返回错误", {
          messages: obs.alerts,
        });
      if (outcome.confirmed) obs.connection.operationConfirmed = true;
      return { ...obs, completed, outcome,...(walletAction?{walletAction}:{}),...(passwordSuggestion?{passwordSuggestion}:{}) };
    } catch (e) {
      if(walletAction?.applied&&walletAction.origin)return walletReturn(t,owner,input,secrets,stats,call,walletAction,completed,steps.length-completed);
      if(!['AUTHORIZATION_REQUIRED','REQUEST_CANCELLED','TASK_STOPPED'].includes(e.code))
        failures.set(fingerprint, (failures.get(fingerprint) || 0) + 1);
      e.details = { ...e.details, completed };
      throw e;
    } finally {
      p.off?.('popup', onPopup);
    }
  }
  async function command(method, input = {}, owner, secrets = {}, meta = {}) {
    const connectionKey=JSON.stringify([owner,meta.projectId||profile.projectId||'local']);
    if(method==='disconnect'){
      // Revoke before awaiting; drain only this owner's actual child operations.
      detachedOwners.add(connectionKey);
      const calls=[...requests.values()].filter(c=>c.owner===owner&&c.projectId===(meta.projectId||profile.projectId||'local'));
      for(const call of calls){call.cancelled=true;call.controller.abort();}
      await Promise.allSettled(calls.map(c=>c.finished));
      const tasks=state.queue.disconnect(owner,meta.projectId||profile.projectId||'local');
      invalidateGroups(new Set(tasks.map(t=>t.id)));
      for(const [key,t] of legacy)if(tasks.includes(t))legacy.delete(key);
      notify();return {ok:true,detached:tasks.length,pagesPreserved:true,requestsPreserved:true};
    }
    if(detachedOwners.has(connectionKey))throw failure('OWNER_CONNECTION_CLOSED','原连接已结束，请恢复同一任务并重新读取');
    // The caller invokes this only after a direct user request to return this
    // task to AI. It changes control ownership, never wallet approval policy.
    // Do it before registering this call: pause-drain cannot wait on itself.
    if(input.userResume!==undefined){
      if(method!=='resume_task'||typeof input.userResume!=='boolean')throw failure('INVALID_ARGUMENT','仅恢复原任务可携带交还操作权设置');
      if(input.userResume){
        if(meta.mode==='readOnly')throw failure('READ_ONLY','只读连接不能交还 AI 操作权');
        const t=state.task(input.taskId,meta.projectId||profile.projectId||'local');
        if(t.kind==='recipe')throw failure('RECIPE_RESTART_REQUIRED','流程请从原流程入口继续，不能自动重放');
        state.queue.assertClaimable(t,owner);
        const pageIds=[...new Set([...(t.pageIds||[]),t.pageId].filter(id=>id&&view.getPage(id)&&!view.getPage(id).isClosed()))];
        if(!pageIds.length){
          // After a normal restart, historical page ids no longer resolve. An
          // unpaused task still needs admission before bind_tab can replace its
          // page; userResume must not turn that recovery into a circular gate.
          // No empty/global handover is allowed while real human control exists.
          if(blockedByHuman(t.id)||t.humanPaused||pausedGroups.has(t.id))throw failure('HUMAN_CONTROL','原任务页面已关闭且仍处于人工接手状态；请在管理窗口交还操作权后恢复，未解除其他页面组的暂停');
        }else{
          for(const id of pageIds){const holder=state.pageOwner(id);if(holder&&holder.id!==t.id)throw failure('TAB_BUSY','原页面已由另一任务组使用，未解除暂停');}
          if(typeof resumeHumanControl!=='function')throw failure('USER_RESUME_UNAVAILABLE','此浏览器实例尚未提供对话恢复入口，请正常重开后继续');
          if(Number(meta.deadlineAt)<=Date.now())throw failure('COMMAND_EXPIRED','恢复请求已过期，未交还操作权');
          state.claim(t,owner);
          if(t.status==='queued')return queuedResult(t);
          const assertCurrent=()=>{
            if(!state.alive(t)||t.owner!==owner)throw failure('TASK_CHANGED','任务归属已变化，未解除其他任务组的暂停');
            for(const id of pageIds){const page=view.getPage(id);if(!page||page.isClosed()||state.pageOwner(id)?.id!==t.id)throw failure('TASK_CHANGED','任务页面归属已变化，请重新核对后继续');}
          };
          const result=await resumeHumanControl({taskId:t.id,pageIds,assertCurrent});
          if(result?.deferred||result?.ok===false)throw failure('HUMAN_CONTROL','恢复时检测到新的手动操作，已保持暂停；结束操作后再说“SATLOOT，继续 AI”');
          assertCurrent();
          resumeFromHuman({}, {pageIds,taskId:t.id});
          explicitPausedGroups.delete(t.id);refreshPause(t);invalidateGroups(new Set([t.id]));
          state.record(t,{method:'user_resume',ok:true,stages:{},durationMs:0,projectId:t.projectId});notify();
        }
      }
    }
    if(blockedByHuman(input.taskId)&&!['tabs','tasks','metrics','release','disconnect','inspect'].includes(method))
      throw failure('HUMAN_CONTROL','你正在接手此环境；可在任务会话说“SATLOOT，继续 AI”，或在管理窗口交还后重新读取页面');
    const received = performance.now(),
      projectId = meta.projectId || profile.projectId || "local";
    input = {...input};
    const call = {working: null, owner, projectId,controller:new AbortController(),taskId:input.taskId, allowPausedRelease:['release','disconnect'].includes(method), cancelled:false, generation: stopGeneration, deadlineAt: Math.min(Date.now() + 30000, Number(meta.deadlineAt) || Infinity)};
    let finished;call.finished=new Promise(resolve=>{finished=resolve;});
    const requestId = meta.requestId || crypto.randomUUID();
    if (requests.has(requestId)) throw failure('INVALID_ARGUMENT','请求编号正在执行，不能重复使用');
    requests.set(requestId,call);
    const metadata = ['tabs', 'tasks', 'metrics'].includes(method);
    const legacyKey = owner + '|' + projectId;
    const knownTask = () => input.taskId
      ? state.data.tasks.find(t => t.id === input.taskId && t.projectId === projectId)
      : legacy.get(legacyKey) || state.data.tasks.find(t => t.owner === owner && t.projectId === projectId && state.alive(t) && (!input.pageId || t.pageId === input.pageId));
    // Freeze the fallback page before another task opens a new active tab.
    if (!metadata && !['release','disconnect'].includes(method) && !input.taskId && !input.pageId && !input.newTab && (method === 'start_task' || !knownTask())) {
      const current = getActive();
      if (current && !current.isClosed() && !state.pageOwner(view.id(current))) input.pageId = view.id(current);
      else if(method==='start_task')input.newTab=true;
    }
    const taskKeys = metadata ? [] : input.taskId ? ['task:' + input.taskId]
      : method === 'start_task' ? [] : ['legacy:' + legacyKey];
    const plan = {
      signal:call.controller.signal,
      taskKeys,
      exclusive: ['release','disconnect'].includes(method) && !input.taskId,
      resolveKeys: () => {
        if (metadata) return [];
        const t = method === 'start_task' ? null : knownTask();
        if (['start_task','resume_task'].includes(method) || t && ['queued','ready'].includes(t.status)) return t ? ['task:'+t.id] : [];
        const ids = [...new Set([t?.pageId, input.pageId].filter(Boolean))];
        const keys = ids.map(id => 'page:' + id);
        if (t) keys.push('task:' + t.id);
        const old = observations.get(input.observationId);
        const url = old?.url || (ids[0] && view.getPage(ids[0])?.url());
        if (needsIdentityLane(method, input, url, old?.elements)) keys.push('identity');
        return keys;
      },
    };
    return scheduler.run(plan, async () => {
      const start = performance.now(),
        stats = { queue: Math.round(start - received) };
      let result;
      try {
        if (stopped(call)) throw failure(call.cancelled?'REQUEST_CANCELLED':'TASK_STOPPED', '调用已取消或环境任务已停止，请重新读取后安排');
        remaining(call);
        if(blockedByHuman(input.taskId)&&!metadata&&!['release','disconnect','inspect'].includes(method))throw failure('HUMAN_CONTROL','本机用户已接手原生窗口，请等待返回；返回后重新读取页面即可继续');
        if(!metadata&&!['release','disconnect','inspect','screenshot','files','downloads','wait_for'].includes(method)){
          const preparingNewPage=method==='start_task'&&input.newTab===true&&!input.pageId;
          await beforeWrite(preparingNewPage?undefined:view.getPage(input.pageId||knownTask()?.pageId),
            preparingNewPage?{newPage:true}:undefined);
        }
        result = await execute(
          method,
          input,
          owner,
          secrets,
          { ...meta, projectId },
          stats,
          call,
        );
        if (stopped(call)&&!result?.walletAction?.applied) throw failure(call.cancelled?'REQUEST_CANCELLED':'TASK_STOPPED', '任务已停止；已发送的动作请核对实际状态');
      } catch (e) {
        const code =
          e.code ||
          (e.name === "TimeoutError"
            ? stats.navigation !== undefined
              ? "NAVIGATION_TIMEOUT"
              : "NO_CONFIRMATION"
            : /net::/i.test(e.message)
              ? "NAVIGATION_FAILED"
              : /closed|Target|销毁|关闭/i.test(e.message)
                ? "TAB_CLOSED"
                : "ACTION_FAILED");
        const intervention = [
          "LOGIN_EXPIRED",
          "AUTHORIZATION_REQUIRED",
          "ACCOUNT_MISMATCH",
          "LOCAL_FILE_APPROVAL_REQUIRED",
          "UNSUPPORTED_BACKGROUND",
        ].includes(code);
        result = {
          ok: false,
          code,
          error: scrubText(e.message, secrets),
          details: scrub(e.details || {}, secrets),
          needsUser: intervention,
          needsRead: ["STALE_OBSERVATION", "PAGE_CHANGED"].includes(code),
        };
        if (
          call.working &&
          [
            "BUSINESS_ERROR",
            "NO_CONFIRMATION",
            "STALE_OBSERVATION",
            "PAGE_CHANGED",
            "LOGIN_EXPIRED",
            "DIALOG_BLOCKING",
          ].includes(code)
        ) {
          try {
            result.state = await inspect(
              target(call.working.pageId),
              call.working,
              { maxText: 3000 },
              secrets,
              stats,
            );
          } catch {}
        }
      }
      const retryCount = stats.retryCount || 0;
      delete stats.retryCount;
      const durationMs = Math.round(performance.now() - received);
      state.record(call.working, {
        method,
        projectId,
        ok: result.ok !== false,
        code: result.code,
        durationMs,
        stages: stats,
        retries: retryCount,
        screenshot: method === "screenshot" && result.ok,
        intervention: result.needsUser,
      });
      notify();
      return {
        ...result,
        timing: {
          totalMs: durationMs,
          stages: stats,
          toolCalls: 1,
          retries: retryCount,
        },
        connection: result.connection || {
          browserConnected: true,
          pageOpened: !!call.working && !!view.getPage(call.working.pageId),
          login: call.working?.checkpoint?.login || "unknown",
          operationConfirmed: false,
        },
      };
    }).catch(error=>({ok:false,code:error.code||'ACTION_FAILED',error:error.message})).finally(()=>{requests.delete(requestId);finished();});
  }
  const timer = setInterval(() => {
    state.expire();
    notify();
  }, 5000);
  timer.unref();
  function leased(p) {
    state.expire();
    return state.data.tasks.some(
      (t) => state.queue.pending(t) && (!p || (t.pageIds || [t.pageId]).includes(view.id(p))),
    );
  }
  function stop() {
    stopGeneration++;
    return scheduler.run({exclusive:true},()=>{state.suspended();observations.clear();approvals.clear();notify();});
  }
  function release(owner) {
    for (const call of requests.values()) if (call.owner===owner) call.cancelled=true;
    const inFlight=[...requests.values()].filter(call=>call.owner===owner).map(call=>call.finished);
    return Promise.allSettled(inFlight).then(()=>{state.suspended(owner);notify();return {ok:true};});
  }
  function approve(id) {
    const a = approvals.get(id);
    if (!a || a.expires < Date.now())
      throw failure("STALE_OBSERVATION", "待确认动作已过期，请重新读取页面");
    if(blockedByHuman(a.taskId)||pausedGroups.has(a.taskId))throw failure('HUMAN_CONTROL','请在接手页面中操作，或先交回此任务组');
    a.approved = true;
    notify();
    return { ok: true };
  }
  function localRelease(taskId) {
    const t = state.data.tasks.find((t) => t.id === taskId);
    if (!t) throw failure("TASK_NOT_FOUND", "任务不存在");
    if(t.kind==='recipe')throw failure('RECIPE_CANCEL_REQUIRED','保存的流程请使用流程取消入口，等待在途操作结束后再释放');
    for (const call of requests.values()) if (call.taskId===taskId || call.working===t) call.cancelled=true;
    return scheduler.run({taskKeys:['task:'+taskId]},async()=>{
      if(state.queue.resourceOwner('identity')?.taskId===t.id)await assertWalletReady(t,{releasing:true});
      state.release(t,t.owner,'cancelled');
      pausedGroups.delete(t.id);explicitPausedGroups.delete(t.id);humanPausedGroups.delete(t.id);humanResumedGroups.delete(t.id);
      for(const [key,a] of approvals)if(a.taskId===taskId)approvals.delete(key);
      notify();return {ok:true,pagesPreserved:true};
    });
  }
  function invalidateGroups(ids) {
    for(const [key,o] of observations)if(ids.has(o.taskId))observations.delete(key);
    for(const [key,a] of approvals)if(ids.has(a.taskId))approvals.delete(key);
  }
  function refreshPause(task) {
    const paused=explicitPausedGroups.has(task.id)||humanPausedGroups.has(task.id);
    if(paused){pausedGroups.add(task.id);state.queue.pause(task.id);}
    else{pausedGroups.delete(task.id);state.queue.resume(task.id);}
  }
  async function drainGroups(ids) {
    await Promise.allSettled([...requests.values()].filter(call=>ids.has(call.taskId||call.working?.id)).map(call=>call.finished));
    invalidateGroups(ids);notify();
  }
  async function taskGroupControl({taskId,action}={}) {
    const task=state.data.tasks.find(t=>t.id===taskId&&(state.queue.pending(t)||action==='resume'&&t.humanPaused&&['suspended','released'].includes(t.status)));
    if(!task)throw failure('TASK_NOT_FOUND','此任务组已经结束，请刷新进度');
    if(!['pause','resume','select'].includes(action))throw failure('INVALID_ARGUMENT','不支持此任务组操作');
    if(action==='select'){
      const page=view.getPage(task.pageId)||(task.pageIds||[]).map(id=>view.getPage(id)).find(Boolean);
      if(!page)throw failure('TAB_CLOSED','此任务组的页面已关闭，请先恢复任务并重新打开页面');
      await selectPage(page);view.activeChanged(page);return {ok:true,taskId,pageId:view.id(page)};
    }
    if(action==='pause'){
      explicitPausedGroups.add(taskId);refreshPause(task);notify();await drainGroups(new Set([taskId]));
    }else{
      if(!state.queue.pending(task)){
        if(blockedByHuman(taskId))throw failure('HUMAN_CONTROL','请先点击“继续全部”交还当前环境');
        humanPausedGroups.delete(taskId);
      }
      explicitPausedGroups.delete(taskId);invalidateGroups(new Set([taskId]));refreshPause(task);notify();
    }
    return {ok:true,taskId,task:state.publicTask(task),needsRead:true,replayed:false};
  }
  function pauseForHuman({preserveTasks=false,pageIds=null}={}) {
    if(!preserveTasks){humanPaused=true;return stop();}
    if(!Array.isArray(pageIds)){humanPaused=true;humanResumedGroups.clear();}
    const tasks=state.queue.holders().filter(t=>!Array.isArray(pageIds)||(t.pageIds||[]).some(id=>pageIds.includes(id)));
    for(const t of tasks){humanResumedGroups.delete(t.id);humanPausedGroups.add(t.id);refreshPause(t);}
    notify();return drainGroups(new Set(tasks.map(t=>t.id)));
  }
  function resumeFromHuman(recovery={},scope={}) {
    // A local handback also clears stale human fences on suspended/queued
    // tasks. They may have lost all tabs while the user managed extensions.
    // This does not claim a task, reopen a page or resume explicit group pauses.
    const ids=new Set(state.data.tasks.filter(t=>(t.humanPaused||humanPausedGroups.has(t.id)||Array.isArray(scope?.pageIds))&&(!scope.taskId||scope.taskId===t.id)&&(!Array.isArray(scope?.pageIds)||(t.pageIds||[]).some(id=>scope.pageIds.includes(id)))).map(t=>t.id));
    for(const t of state.data.tasks)if(ids.has(t.id)){humanPausedGroups.delete(t.id);if(humanPaused&&Array.isArray(scope?.pageIds))humanResumedGroups.add(t.id);refreshPause(t);}
    invalidateGroups(ids);if(!Array.isArray(scope?.pageIds)){humanPaused=false;humanResumedGroups.clear();}notify();return {ok:true,needsRead:true,replayed:false};
  }
  return {
    command,
    leased,
    release,
    stop,
    // Set the admission barrier synchronously, before draining in-flight work.
    // Resume never replays a click or a saved recipe; tasks need a fresh read.
    pauseForHuman,
    resumeFromHuman,
    taskGroupControl,
    humanPaused:()=>humanPaused,
    state,
    files,
    approve,
    localRelease,
    cancelRequest(id){const call=requests.get(id);if(call){call.cancelled=true;call.controller.abort();}return {ok:true,cancelled:!!call};},
    setTaskWaiting(taskId,reason='wallet_confirmation'){const task=state.data.tasks.find(t=>t.id===taskId);if(!task)throw failure('TASK_NOT_FOUND','任务不存在');const result=state.waiting(task,task.owner,reason);notify();return result;},
    close: async () => {
      clearInterval(timer);
      context.off?.('page',taskPageAdded);
      await stop();
      await files?.close();
    },
  };
}
module.exports = { createAgentBrowser, METHODS };
