// Shared validation for the local-owner metadata channel. Never starts a browser.
const fail = message => {throw Object.assign(new Error(message), {code:'INVALID_ARGUMENT'});};
function handoffId(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/.test(value)) fail('工作台交接编号不正确');
  return value;
}
function validateMetadata(method, input) {
  if (method === 'promptSitePassword') {
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key=>!['profileId','origin','account'].includes(key))) fail('网站密码输入请求只允许环境、网站来源与账号');
    if (typeof input.profileId !== 'string' || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(input.profileId)) fail('请填写已有环境编号');
    if (typeof input.origin !== 'string' || input.origin.length > 2000 || /[\u0000-\u0020\u007f]/.test(input.origin)) fail('请填写不含登录信息的 HTTPS 网站来源');
    let origin;try { origin=new URL(input.origin); } catch { fail('请填写完整 HTTPS 网站来源'); }
    if (origin.protocol !== 'https:' || origin.username || origin.password || origin.search || origin.hash || origin.pathname !== '/') fail('网站来源不能包含路径、查询或登录信息');
    if (typeof input.account !== 'string' || !input.account.trim() || input.account.length > 320 || /[\u0000-\u001f\u007f]/.test(input.account)) fail('请输入此网站的账号');
    return {profileId:input.profileId,origin:origin.origin,account:input.account.trim()};
  }
  if (method === 'prepare') {
    const keys=['projectId','taskId','profileId','taskRevision','expectedSourceKey','expectedLastSyncedAt','conversationThreadId','idempotencyKey','instruction','client','conversationMode'];
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key=>!keys.includes(key))) fail('准备交接参数不正确');
    for (const key of ['projectId','taskId']) if (typeof input[key] !== 'string' || !/^[^\s\u0000-\u001f]{1,100}$/.test(input[key])) fail('请填写已有项目及任务编号');
    for (const key of ['profileId','conversationThreadId']) if (typeof input[key] !== 'string' || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(input[key])) fail('请填写已有环境及已登记的原 Codex 会话');
    if (!Number.isSafeInteger(input.taskRevision) || input.taskRevision < 1) fail('请先读取当前任务版本');
    if (typeof input.expectedSourceKey !== 'string' || !/^[a-f\d]{64}$/.test(input.expectedSourceKey)) fail('请先核对工作台来源');
    if (typeof input.expectedLastSyncedAt !== 'string' || input.expectedLastSyncedAt.length > 40 || !Number.isFinite(Date.parse(input.expectedLastSyncedAt))) fail('请先核对工作台缓存时间');
    if (typeof input.idempotencyKey !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{7,119}$/.test(input.idempotencyKey)) fail('交接请求幂等编号不正确');
    if (input.client !== undefined && input.client !== 'codex' || input.conversationMode !== undefined && input.conversationMode !== 'existing') fail('本机所有者准备只允许已登记的原 Codex 会话');
    if (input.instruction !== undefined && (typeof input.instruction !== 'string' || input.instruction.length > 3000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(input.instruction))) fail('补充说明格式或长度不正确');
    return {...input,client:'codex',conversationMode:'existing'};
  }
  if (['listProgress','recordProgress','openProgressConversation'].includes(method)) {
    const keys = method === 'listProgress' ? ['projectId','taskId','limit','offset'] : method === 'openProgressConversation' ? ['projectId','taskId','recordId','expectedSourceKey'] : ['projectId','taskId','threadId','status','result','nextAction','evidence','idempotencyKey','expectedSourceKey','expectedLastSyncedAt','expectedTaskRevision','expectedProgressRevision'];
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !keys.includes(key))) fail('本机任务进度参数不正确');
    for (const key of ['projectId','taskId']) if (typeof input[key] !== 'string' || !/^[^\s\u0000-\u001f]{1,100}$/.test(input[key])) fail('请填写已有项目及任务编号');
    if (method === 'listProgress') {
      if (input.limit !== undefined && (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 100)) fail('每页记录数量应为 1 到 100');
      if (input.offset !== undefined && (!Number.isSafeInteger(input.offset) || input.offset < 0 || input.offset > 1000000)) fail('记录分页位置不正确');
    } else if (method === 'openProgressConversation') {
      if (typeof input.recordId !== 'string' || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(input.recordId)) fail('请先读取当前任务的最新本机记录');
      if (typeof input.expectedSourceKey !== 'string' || !/^[a-f\d]{64}$/.test(input.expectedSourceKey)) fail('请先读取任务进度，核对工作台来源');
    } else {
      if (input.threadId !== undefined && (typeof input.threadId !== 'string' || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(input.threadId))) fail('请填写已登记的原 Codex 会话编号');
      if (!['needs_user','waiting_external','review'].includes(input.status)) fail('本机任务进度状态不正确');
      for (const [key,maximum] of [['result',6000],['nextAction',3000],['evidence',5000]]) if (input[key] !== undefined && (typeof input[key] !== 'string' || input[key].length > maximum || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(input[key]))) fail('本机任务进度文字过长或格式不正确');
      if (typeof input.result !== 'string' || !input.result.trim()) fail('请填写已核实进度或实际卡点');
      if (typeof input.idempotencyKey !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{7,119}$/.test(input.idempotencyKey)) fail('进度请求幂等编号不正确');
      if (typeof input.expectedSourceKey !== 'string' || !/^[a-f\d]{64}$/.test(input.expectedSourceKey)) fail('请先读取任务进度，核对工作台来源');
      if (typeof input.expectedLastSyncedAt !== 'string' || input.expectedLastSyncedAt.length > 40 || !Number.isFinite(Date.parse(input.expectedLastSyncedAt))) fail('请先读取任务进度，核对缓存版本');
      for (const [key,minimum] of [['expectedTaskRevision',1],['expectedProgressRevision',0]]) if (!Number.isSafeInteger(input[key]) || input[key] < minimum) fail('任务或进度版本不正确');
    }
    return {...input};
  }
  if (method === 'inventory') {
    const keys = ['projectId','includeArchived','limit','offset','taskLimit','taskOffset'];
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !keys.includes(key))) fail('工作台摘要参数不正确');
    if (input.projectId !== undefined && (typeof input.projectId !== 'string' || !/^[^\s\u0000-\u001f]{1,100}$/.test(input.projectId))) fail('项目编号不正确');
    if (input.includeArchived !== undefined && typeof input.includeArchived !== 'boolean') fail('归档筛选不正确');
    for (const key of ['limit','taskLimit']) if (input[key] !== undefined && (!Number.isSafeInteger(input[key]) || input[key] < 1 || input[key] > 100)) fail('每页数量应为 1 到 100');
    for (const key of ['offset','taskOffset']) if (input[key] !== undefined && (!Number.isSafeInteger(input[key]) || input[key] < 0 || input[key] > 1000000)) fail('分页位置不正确');
    if ((input.limit ?? 20) * (input.taskLimit ?? 50) > 1000) fail('每次摘要最多读取 1000 项任务，请减小项目或任务每页数量');
    return {...input};
  }
  if(['conversations','setConversation','route'].includes(method)){
    const keys={conversations:['projectId'],setConversation:['projectId','threadId','title','makeDefault','exclude'],route:['handoffId','threadId']}[method];
    if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!keys.includes(key)))fail('项目会话参数不正确');
    if(input.projectId!==undefined&&(typeof input.projectId!=='string'||!input.projectId||input.projectId.length>100))fail('项目编号不正确');
    if(method!=='conversations'&&(typeof input.threadId!=='string'||!/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(input.threadId)))fail('Codex 对话编号不正确');
    if(method==='route')handoffId(input.handoffId);
    if(input.title!==undefined&&(typeof input.title!=='string'||input.title.length>150))fail('会话名称不正确');
    for(const key of ['makeDefault','exclude'])if(input[key]!==undefined&&typeof input[key]!=='boolean')fail('会话设置不正确');
    if(method==='conversations'&&!input.projectId||method==='setConversation'&&!input.exclude&&(!input.projectId||!input.title))fail('请填写项目和会话名称');
    return {...input};
  }
  if (!['get','report'].includes(method)) fail('此工作台交接操作未开放');
  const allowed = method === 'get' ? ['handoffId','profileId'] : ['handoffId','status','result','nextAction','evidence','threadId'];
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !allowed.includes(key))) fail('工作台交接参数不正确');
  const result = {...input, handoffId:handoffId(input.handoffId)};
  if (method === 'get') {
    if (input.profileId !== undefined && (typeof input.profileId !== 'string' || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(input.profileId))) fail('环境编号不正确');
  } else {
    result.status = input.status || 'review';
    if (!['running','needs_user','review','failed'].includes(result.status)) fail('交接结果状态不正确');
    for (const [key, limit] of [['result',6000],['nextAction',3000],['evidence',5000],['threadId',120]])
      if (input[key] !== undefined && (typeof input[key] !== 'string' || input[key].length > limit)) fail('交接结果内容过长或格式不正确');
    if (typeof input.result !== 'string' || !input.result.trim()) fail('请记录实际结果或待处理问题');
    if (input.threadId && !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(input.threadId)) fail('Codex 对话编号不正确');
  }
  return result;
}
module.exports = {handoffId, validateMetadata};
