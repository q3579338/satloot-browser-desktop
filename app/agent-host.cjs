const fs = require("node:fs"),
  path = require("node:path");
const { METHODS, READ_ONLY, assertMode } = require("./agent-protocol.cjs");
const { safeUrl } = require("./agent-state.cjs");
const { ownerProject,createOwnerLifetimes } = require('./agent-owner.cjs');
const {handoffId:checkHandoffId, validateMetadata} = require('./workspace-task-tools.cjs');
const {validateJob:validateWalletIdentityJob} = require('./wallet-identity-control.cjs');
const {createRequestContext,requestContextOf} = require('./request-context.cjs');
const {errorResult} = require('./error-protocol.cjs');
const {checkId} = require('./core.cjs');
function createAgentHost({
  vault,
  children,
  unseal,
  viewRequest,
  openProfile,
  openManualProfile,
  withRuntime,
  withMetadata,
  dispatch,
  automate,
  cancelAutomation,
  detachAutomation=()=>{},
  projectBound,
  entitlement,
  onActivity = () => {},
  currentEnvironment,
}) {
  const lifetimes=createOwnerLifetimes({onClose:async(session,drain)=>{
    detachAutomation(session.id);
    // Start child revocation immediately. It independently drains real child
    // promises even if an RPC deadline has already returned an unknown result.
    const detach=[...session.bindings.values()].map(async b=>{
      if(children.get(b.profileId)!==b.record)return;
      const result=await viewRequest(b.profileId,'disconnect',{}, {owner:b.owner,projectId:b.projectId,mode:'workspaceWrite'});
      if(result?.ok===false)throw Object.assign(Error('任务连接清理未完成，原预留保持'),{code:result.code});
    });
    const results=await Promise.allSettled([drain(),...detach]);
    const failures=results.flatMap((r,index)=>r.status==='rejected'?[{...(index?{profileId:[...session.bindings.values()][index-1].profileId,projectId:[...session.bindings.values()][index-1].projectId}:{}),code:/^[A-Z_]{1,64}$/.test(r.reason?.code||'')?r.reason.code:'OWNER_DETACH_INCOMPLETE'}]:[]);
    return {ok:!failures.length,...(failures.length?{code:'OWNER_DETACH_INCOMPLETE',failures}:{})};
  }});
  async function observe(job,requestContext,fn){
    const tracked=job.handoffId&&require('./handoff-activity.cjs').activityMethods[job.method];
    const notify=(phase,result)=>{if(!tracked)return;try{onActivity({handoffId:job.handoffId,profileId:job.profileId,projectId:job.projectId,method:job.method,phase,requestId:requestContext.requestId,runtimeTaskId:result?.taskId||job.input?.taskId||null,...(phase==='finished'?{ok:result?.ok!==false,code:result?.code||null,queued:result?.queued===true||result?.task?.status==='queued'}:{})});}catch{/* Progress persistence never changes an already dispatched browser outcome. */}};
    notify('started');try{const result=await fn();notify('finished',result);return result;}catch(error){notify('finished',{ok:false,code:error.code});throw error;}
  }
  async function agent(job, p, requestContext,session) {
    requestContext.throwIfCancelled('agent-admission');
    if (
      !/^[\w-]{1,100}$/.test(job.owner || "") ||
      !METHODS.includes(job.method)
    )
      throw Object.assign(Error("本机执行会话或工具参数不正确"), {
        code: "INVALID_ARGUMENT",
      });
    assertMode(job.method, job.input, job.mode);
    if (job.method === "save_recipe") {
      const recipe = require("./automation.cjs").normalizeRecipe({
        ...job.input,
        profileId: p.id,
      });
      for (const origin of recipe.origins)
        if (
          origin.startsWith("chrome-extension:") &&
          !p.extensions.some(
            (e) => e.enabled && origin === "chrome-extension://" + e.chromeId,
          )
        )
          throw Error("流程来源不是当前环境启用的扩展");
      requestContext.markDispatched('host-recipe-save');
      return dispatch("recipe.save", {
        ...recipe,
        profileId: p.id,
        _fromAgent: true,
        ownerApproved: false,
      });
    }
    if (['release','disconnect'].includes(job.method) && !children.has(p.id))
      return { ok: true, pagesPreserved: true };
    if (job.method === "tasks" && !children.has(p.id))
      return {
        ok: true,
        tasks: inventory(p.id).tasks.filter(
          (t) => t.projectId === job.projectId,
        ),
        connection: {
          browserConnected: false,
          pageOpened: false,
          login: "unknown",
          operationConfirmed: false,
        },
      };
    // Queries must never silently launch or switch a user's browser runtime.
    // A write-capable MCP connection does not turn a tab/status read into a
    // request to close manual Chrome and relaunch it under automation.
    const query=['tabs','inspect','files','downloads','screenshot','metrics'].includes(job.method);
    if(query&&!children.has(p.id))throw Object.assign(Error('这个环境尚未打开；查询不会自动启动浏览器'),{code:'CONNECTION_FAILED'});
    if(query&&children.get(p.id)?.role==='manual')throw Object.assign(Error('当前是原生手动模式；tabs 等查询不会接管浏览器。用户已授权执行时，先查看 tasks，再调用 start_task 或 resume_task，由 SATLOOT 完成控制交接；工作台任务请经 workspace_task_browser 调用。不要仅因此要求用户手动切换或更新程序'),{code:'BACKGROUND_HANDOFF_REQUIRED'});
    if (!children.has(p.id)&&!withRuntime) {
      if (job.mode === "readOnly")
        throw Object.assign(Error("只读任务不能启动环境"), {
          code: "READ_ONLY",
        });
      requestContext.markDispatched('host-profile-open');
      await openProfile(p.id,{requestContext});
      requestContext.throwIfCancelled('host-profile-ready');
    }
    let secrets = {};
    if(withRuntime&&!children.has(p.id)&&job.mode==='readOnly')throw Object.assign(Error('只读任务不能启动环境'),{code:'READ_ONLY'});
    const invoke=()=>{
      // Credential access and the final IPC call happen only after admission,
      // never while a cancelled request is still waiting for a runtime.
      requestContext.throwIfCancelled('agent-before-view');
      secrets = vault.data.automationSecrets?.[p.id] ? unseal(vault.data.automationSecrets[p.id]) : {};
      requestContext.throwIfCancelled('agent-before-dispatch');
      if(!['tasks','tabs','metrics'].includes(job.method)&&children.get(p.id)?.role!=='manual')
        lifetimes.bind(session,{profileId:p.id,projectId:job.projectId,owner:job.owner,record:children.get(p.id)});
      return viewRequest(p.id, job.method, job.input || {}, {
        owner:job.owner,secrets,projectId:job.projectId,mode:job.mode,
        ...requestContext.metadata(),requestContext,
      });
    };
    const metadata=(query||['tasks','release','disconnect'].includes(job.method))&&children.has(p.id);
    const result = metadata&&withMetadata ? await withMetadata(p.id,invoke,{requestContext,control:['release','disconnect'].includes(job.method)}) : withRuntime ? await withRuntime(p.id,invoke,{allowHandoff:job.mode!=='readOnly',requestContext}) : await invoke();
    requestContext.throwIfCancelled('agent-view-complete');
    return {
      ...result,
      ...(job.method === "metrics"
        ? {
            controlTelemetry: require("./agent-telemetry.cjs").summary(
              vault.root,
              { projectId: job.projectId },
            ),
          }
        : {}),
      secretNames: Object.keys(secrets),
    };
  }
  async function execute(job, transport = {}) {
    let requestContext, ownsContext = false;
    try {
      if (!job || Buffer.byteLength(JSON.stringify(job)) > 64000)
        throw Error("本机请求过大");
      const created = Date.parse(job.createdAt);
      if (
        !Number.isFinite(created) ||
        Date.now() - created > 300000 ||
        created > Date.now() + 10000
      )
        throw Object.assign(Error("本机调用已过期，请重新安排"),{code:'REQUEST_TIMEOUT',details:{outcome:'not-dispatched',retryable:false}});
      requestContext = requestContextOf(transport);
      if (!requestContext) {
        ownsContext = true;
        const timeout = job.action === 'run' ? 190000 : 65000;
        requestContext = createRequestContext({requestId:job.requestId??job.id,deadlineAt:job.deadlineAt??created+timeout,timeout});
      }
      requestContext.throwIfCancelled('host-admission');
      const result = await executeJob(job, transport, requestContext);
      requestContext.throwIfCancelled('host-complete');
      return result;
    } catch (e) {
      return errorResult(e,requestContext,{fallbackCode:/关闭/.test(e.message)?'TAB_CLOSED':'ACTION_FAILED'});
    } finally {
      if (ownsContext) requestContext?.dispose();
    }
  }
  async function executeJob(job, transport, requestContext) {
      if (job.action === 'control-context') {
        if (transport.scope !== 'owner') throw Object.assign(Error('当前环境仅允许本机所有者通道读取'), {code:'OWNER_REQUIRED'});
        if (!currentEnvironment) throw Object.assign(Error('当前环境选择尚未连接'), {code:'RUNTIME_UNAVAILABLE'});
        return {ok:true, ...currentEnvironment.snapshot(),ownerConnectionCleanup:lifetimes.diagnostics()};
      }
      const useCurrent = job.useCurrentEnvironment === true;
      if (useCurrent && (transport.scope !== 'owner' || job.handoffId !== undefined || job.action !== 'agent' || job.method !== 'start_task'))
        throw Object.assign(Error('只有未绑定项目的新任务可以默认使用当前环境'), {code:'PROJECT_SCOPE'});
      if (useCurrent && !currentEnvironment) throw Object.assign(Error('当前环境选择尚未连接'), {code:'RUNTIME_UNAVAILABLE'});
      const starts = job.action === 'agent' && ['start_task','resume_task'].includes(job.method) || job.action === 'run';
      if (starts && job.action === 'agent') assertMode(job.method, job.input, job.mode);
      const admission = starts ? currentEnvironment?.begin({profileId:job.profileId,useCurrent,name:job.input?.name}) : null;
      try {
        const result = await executeProfileJob(job, transport, requestContext);
        if (job.action === 'agent') admission?.complete(result);
        return starts ? {...result,profileId:job.profileId,...(useCurrent?{environmentSelection:'current'}:{})} : result;
      } finally { admission?.release(); }
  }
  async function executeProfileJob(job, transport, requestContext) {
      if(job.action==='x-panel'){
        const input=require('./bundled-x-panel.cjs').validateJob(job,transport.scope);
        requestContext.throwIfCancelled('host-x-panel-admission');
        if(input.method==='install')requestContext.markDispatched('host-x-panel-install');
        return dispatch('xPanel.'+input.method,{id:input.id,requestContext});
      }
      if(job.action==='manual-login'){
        if(transport.scope!=='owner'||job.projectId!==undefined||job.handoffId!==undefined)throw Object.assign(Error('真正手动登录仅允许本机所有者指定环境'),{code:'OWNER_REQUIRED'});
        if(job.mode==='readOnly')throw Object.assign(Error('只读请求不能启动或切换环境'),{code:'READ_ONLY'});
        if(job.mode!=='workspaceWrite'||Object.keys(job).some(key=>!['id','action','profileId','mode','createdAt','requestId','deadlineAt'].includes(key)))throw Object.assign(Error('手动登录请求包含不支持的参数'),{code:'INVALID_ARGUMENT'});
        checkId(job.profileId);
      }
      if (job.action === 'wallet-identity') {
        if (transport.scope !== 'owner') throw Object.assign(Error('钱包登记仅允许本机所有者通道访问'), {code:'OWNER_REQUIRED'});
        const request = validateWalletIdentityJob(job);
        // The running manager owns persistence. This branch never acquires a
        // browser lease, unseals credentials, starts or changes an environment.
        requestContext.markDispatched('host-wallet-identity');
        return await dispatch('wallet.identity.' + request.method, {...request.input,profileId:request.profileId});
      }
      if (job.action === 'workspace-task') {
        if (transport.scope !== 'owner') throw Object.assign(Error('交接任务记录仅允许本机所有者读取或报告'), {code:'OWNER_REQUIRED'});
        const input = validateMetadata(job.method, job.input);
        if(job.method==='promptSitePassword'){
          if(Object.keys(job).some(key=>!['id','action','method','input','createdAt','requestId','deadlineAt'].includes(key)))throw Object.assign(Error('网站密码输入请求包含不支持的调用字段'),{code:'INVALID_ARGUMENT'});
          requestContext.markDispatched('host-site-password-prompt');
          const result=await dispatch('sitePassword.prompt',input);
          if(result?.ok!==true)return {ok:false,code:result?.code==='MANAGER_NOT_VISIBLE'?'MANAGER_NOT_VISIBLE':'ACTION_FAILED',error:result?.code==='MANAGER_NOT_VISIBLE'?'请先自行打开 SATLOOT 管理器；不会恢复最小化窗口或抢焦点':'未能准备本机密码输入请求'};
          if(!/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(result.requestId||'')||!['pending','displayed','deferred'].includes(result.status)||result.profileId!==input.profileId||result.origin!==input.origin||result.account!==input.account)throw Object.assign(Error('本机密码输入请求回执不匹配'),{code:'INVALID_RESPONSE'});
          // A prompt receipt can never become a password-reading endpoint.
          return {ok:true,requestId:result.requestId,status:result.status,profileId:input.profileId,origin:input.origin,account:input.account};
        }
        requestContext.markDispatched('host-workspace-metadata');
        return await dispatch('workspace.handoff.' + job.method, input);
      }
      const p = vault.get(job.profileId);
      // The trusted transport closure supplies scope; a job's own scope/owner
      // fields can never grant access to the local owner channel.
      if (job.handoffId !== undefined) {
        checkHandoffId(job.handoffId);
        const response = await dispatch('workspace.handoff.get', {handoffId:job.handoffId,profileId:p.id});
        requestContext.throwIfCancelled('host-handoff-checked');
        const record = response?.handoff;
        if (response?.ok === false || !record || record.id !== job.handoffId || record.profileId !== p.id || record.projectId !== job.projectId || !projectBound(p, record.projectId))
          throw Object.assign(Error('交接任务与浏览器环境或项目不匹配'), {code:'HANDOFF_SCOPE'});
        if (job.input && (Object.hasOwn(job.input,'profileId') || Object.hasOwn(job.input,'projectId'))) throw Object.assign(Error('浏览器输入不能覆盖交接环境或项目'), {code:'HANDOFF_SCOPE'});
      }
      else if (transport.scope === 'owner') job = { ...job, projectId: ownerProject(p.id) };
      else if (!projectBound(p, job.projectId))
        throw Object.assign(Error("项目与浏览器环境绑定不匹配"), {
          code: "PROJECT_SCOPE",
        });
      const license = entitlement();
      if (
        license.requiresActivation &&
        !license.valid &&
        job.action !== "stop" &&
        !(job.action === "agent" && READ_ONLY.includes(job.method))
      )
        throw Object.assign(Error("此发行版需要有效授权码"), {
          code: "LICENSE_REQUIRED",
        });
      requestContext.throwIfCancelled('host-authorized');
      if(job.action==='manual-login'){
        if(!openManualProfile)throw Object.assign(Error('手动环境交接接口尚未连接'),{code:'RUNTIME_UNAVAILABLE'});
        const record=await openManualProfile(p.id,{requestContext});
        requestContext.throwIfCancelled('host-manual-ready');
        if(!record||children.get(p.id)!==record||record.role!=='manual')throw Object.assign(Error('环境在手动交接后已变化，请核对实际状态；未重试'),{code:'RUNTIME_CHANGED'});
        const state=record.viewState;
        if(state?.manualUncontrolled!==true||state.runtime?.automationConnected!==false||state.runtime?.headless!==false)throw Object.assign(Error('未能核实真正手动浏览器状态，请查看环境；未报告成功或重试'),{code:'INVALID_RESPONSE'});
        return {ok:true,profileId:p.id,runtimeRole:record.role,manualUncontrolled:true,automationConnected:state.runtime.automationConnected,headless:state.runtime.headless,login:'unknown',replayed:false};
      }
      if(['agent','run','stop'].includes(job.action))lifetimes.assertOwner(transport.ownerSession,job.owner,job.handoffId);
      if (job.action === "agent") return await observe(job,requestContext,()=>agent(job, p, requestContext,transport.ownerSession));
      if (job.action === "run") {
        if(job.mode==='readOnly')throw Object.assign(Error('只读任务不能执行流程'),{code:'READ_ONLY'});
        const r = (vault.data.recipes?.[p.id] || []).find(
          (r) => r.id === job.recipeId,
        );
        if (!r?.enabled || !r?.allowWorkspace)
          throw Error("流程未启用或未允许工作台调用");
        return await automate(p.id, r.id, {requestContext,projectId:job.projectId,owner:job.owner,clientJobId:job.clientJobId,sessionId:transport.ownerSession?.id});
      }
      if (job.action === "open") {
        if(job.mode==='readOnly')throw Object.assign(Error('只读任务不能启动或切换环境'),{code:'READ_ONLY'});
        await openProfile(p.id, {requestContext});
        requestContext.throwIfCancelled('host-open-complete');
        return {
          ok: true,
          connection: {
            browserConnected: true,
            pageOpened: true,
            login: "unknown",
            operationConfirmed: null,
          },
        };
      }
      if (job.action === "stop") {
        if(typeof job.recipeId!=='string'||!job.recipeId)throw Object.assign(Error('请指定要停止的流程'),{code:'INVALID_ARGUMENT'});
        if(!cancelAutomation)throw Object.assign(Error('流程取消通道尚未连接'),{code:'RUNTIME_UNAVAILABLE'});
        requestContext.markDispatched('host-recipe-cancel');
        return cancelAutomation(p.id,{recipeId:job.recipeId,projectId:job.projectId,...(job.owner?{owner:job.owner}:{}),...(job.clientJobId?{clientJobId:job.clientJobId}:{}),...(transport.ownerSession?{sessionId:transport.ownerSession.id}:{})});
      }
      throw Error("不支持的工作台操作");
  }
  function inventory(id) {
    const p = vault.get(id),
      file = path.join(vault.folder(id), ".ai-tasks.enc");
    let saved = { tasks: [], metrics: {}, events: [] };
    if (fs.existsSync(file)) saved = unseal(fs.readFileSync(file, "utf8"));
    const running = children.has(id);
    const queued=saved.tasks.filter(t=>running&&t.owner&&t.status==='queued').sort((a,b)=>(a.queueSequence||0)-(b.queueSequence||0));
    return {
      profileId: id,
      name: p.name,
      mainWallet: require('./wallet-identity.cjs').identityFromData(vault.data,id),
      running,
      tasks: saved.tasks.map((t) => ({
        id: t.id,
        name: t.name,
        projectId: t.projectId,
        pageId: t.pageId,
        pageIds:t.pageIds||[t.pageId].filter(Boolean),
        kind:t.kind||'agent',
        status:running&&t.owner&&['active','queued','ready','waiting_confirmation'].includes(t.status)?t.status:
          ['released','completed','cancelled'].includes(t.status)?t.status:'suspended',
        queuePosition:queued.includes(t)?queued.indexOf(t)+1:0,
        waitingFor:running?t.waitingFor||null:null,
        updatedAt: t.updatedAt,
        checkpoint: t.checkpoint
          ? { ...t.checkpoint, url: safeUrl(t.checkpoint.url) }
          : null,
        metrics: t.metrics,
      })),
      metrics: saved.metrics,
      events: saved.events?.slice(-30) || [],
      pendingApprovals: children.get(id)?.agentStatus?.pendingApprovals || [],
    };
  }
  return { execute, inventory,lifetimes };
}
module.exports = { createAgentHost };
