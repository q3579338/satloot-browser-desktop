'use strict';

// A local handoff only prepares a desktop composer. The user sends the prompt
// in Codex; this module never starts an agent or publishes a website update.
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID, createHash} = require('node:crypto');
const {sameProject,linkedProjectIds,canonicalProjectId}=require('./project-aliases.cjs');
const {bindProject} = require('./project-catalog.cjs');
const {endpoint} = require('./workspace-client.cjs');
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const MAX_RECORDS = 500, MAX_BYTES = 4 * 1024 * 1024, MAX_URL = 1900;
const REPORT_STATES = new Set(['running', 'needs_user', 'review', 'failed']);
const FINAL_REPORT_STATES = new Set(['needs_user', 'review', 'failed']);

class HandoffError extends Error {
  constructor(message, code = 'HANDOFF_INVALID', status = 400) {
    super(message); this.name = 'HandoffError'; this.code = code; this.status = status;
  }
}
function text(value, maximum, label, required = false) {
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string' || value.length > maximum || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) throw new HandoffError(label + '格式或长度不正确');
  const clean = value.trim();
  if (required && !clean) throw new HandoffError('请填写' + label);
  return clean;
}
function identifier(value, label, uuid = false) {
  const result = text(value, uuid ? 36 : 100, label, true);
  if (/\s/.test(result) || (uuid && !UUID.test(result))) throw new HandoffError(label + '不正确');
  return uuid?result.toLowerCase():result;
}
function safeText(value) {
  return value.replace(/\bsk-[a-zA-Z0-9_-]{12,}\b/g, '[密钥已隐藏]')
    .replace(/\bBearer\s+[a-zA-Z0-9._~-]{16,}/gi, 'Bearer [已隐藏]')
    .replace(/((?:password|passwd|secret|access_token|refresh_token|api[_-]?key|私钥|助记词|密码)\s*[=:：]\s*)[^\s,;，；]+/gi, '$1[已隐藏]')
    .replace(/https?:\/\/[^\s<>"']+/gi, value => {
      try {
        const url = new URL(value);
        if (!url.username && !url.password && ![...url.searchParams.keys()].some(k => /token|password|secret|key|auth|signature/i.test(k))) return value;
        url.username = ''; url.password = '';
        for (const key of [...url.searchParams.keys()]) if (/token|password|secret|key|auth|signature/i.test(key)) url.searchParams.set(key, '[已隐藏]');
        return url.href;
      } catch { return '[链接格式无法读取]'; }
    });
}
function fields(value, sizes) {
  return Object.fromEntries(Object.entries(sizes).map(([key, limit]) => [key, safeText(text(value?.[key], limit, '任务内容'))]));
}
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const nameSegments = new Intl.Segmenter('zh', {granularity: 'grapheme'});
function composerName(value, fallback, budget) {
  // Names are previews only. Keep account details and links in the encrypted
  // handoff, and truncate whole graphemes before URL encoding, never UTF-16 halves.
  const name = safeText(String(value || ''))
    .replace(/https?:\/\/[^\s<>"']+/gi, '[链接]')
    .replace(/[\p{L}\p{N}.!#$%&'*+/=?^_`{|}~-]+@(?:[\p{L}\p{N}-]+\.)+[\p{L}\p{N}-]+/gu, '[账号]')
    .replace(/(?:token|authorization|cookie|session|username|account|用户名|账号)\s*[=:：]\s*[^\s,;，；]+/gi, '[已隐藏]')
    .replace(/\b[a-f\d]{32,}\b/gi, '[已隐藏]')
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069「」]/g, ' ')
    .replace(/[\uD800-\uDFFF]/gu, '').replace(/\s+/g, ' ').trim() || fallback;
  if (encodeURIComponent(name).length <= budget) return name;
  let short = '';
  for (const {segment} of nameSegments.segment(name)) {
    if (encodeURIComponent(short + segment + '…').length > budget) break;
    short += segment;
  }
  return short ? short + '…' : fallback;
}

function writeBridge(root, paths) {
  if (paths === undefined) return false;
  const verified = {};
  try {
    for (const name of ['executable', 'cli', 'tools']) {
      const value = paths?.[name];
      if (typeof value !== 'string' || !path.isAbsolute(value) || /[\u0000-\u001f]/.test(value)) throw Error();
      verified[name] = fs.realpathSync(value);
      if (!fs.statSync(verified[name]).isFile()) throw Error();
    }
  } catch { throw new HandoffError('本机 Codex 备用接口路径不可用', 'HANDOFF_BRIDGE', 500); }
  const bridge = {
    kind: 'satloot-codex-local-bridge', version: 1, paths: verified,
    instructions: [
      'Use this fallback only when the SATLOOT workspace_task tools are missing. Read the handoff first; never prepare a new handoff here.',
      'Invoke paths.executable with an argv array using spawn/execFile, shell:false, windowsHide:true, piped stdin/stdout, and ELECTRON_RUN_AS_NODE=1. Do not interpolate task data into a shell command.',
      'Send JSON.stringify(payload) to stdin. Read JSON from stdout and check ok/error before continuing. Keep task content and secrets out of command arguments.',
      'For browser calls use only the profileId and projectId returned by get, always include --handoff, and keep one owner value for the handoff. The manager validates this binding.',
      'Operate silently in the background. Release the browser lease at the end, then report the actual result. Do not read profiles, cookies, wallet data or local vault files.',
    ],
    metadata: {
      argv: ['<paths.cli>', 'workspace-task', '--owner'],
      get: {method: 'get', input: {handoffId: '<handoffId from the Codex prompt>'}},
      report: {method: 'report', input: {handoffId: '<same handoffId>', status: 'review', result: '<actual result>', nextAction: '<next step>', evidence: '<evidence as a string>'}},
      reportNotes: 'status: running | needs_user | review | failed. Optional threadId must be the real Codex conversation UUID. This saves locally, never publishes to the website.',
    },
    browsercalls: {
      argv: ['<paths.cli>', 'agent', '--profile', '<handoff.profileId>', '--project', '<handoff.projectId>', '--handoff', '<handoff.id>'],
      stdin: {owner: '<handoff.id>', mode: 'workspaceWrite', method: '<agent method>', input: {}},
      toolsModule: 'paths.tools exports browserTools schemas and BrowserTools. Inspect schemas for required inputs. For direct CLI calls map read_page to inspect and perform to act; other agent method names stay unchanged. profileId is a fixed argv value, not an input field.',
      lifecycle: 'Use tasks, then resume_task or start_task. Use current observationId and element refs. Finish with method=release, input={} and the same owner. The --handoff flag is required for every browser call.',
    },
  };
  const file = path.join(root, '.satloot-bridge.json'), content = JSON.stringify(bridge, null, 2) + '\n';
  try {
    if (fs.existsSync(file)) {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16384 || JSON.stringify(JSON.parse(fs.readFileSync(file, 'utf8'))) !== JSON.stringify(bridge)) throw Error();
      return true; // Reuse only the identical generated file; never overwrite a user file.
    }
    const fd = fs.openSync(file, 'wx', 0o600);
    try { fs.writeFileSync(fd, content, 'utf8'); } finally { fs.closeSync(fd); }
    return true;
  } catch { throw new HandoffError('备用接口说明未能创建，已有文件保持不变，请检查 Codex 工作目录', 'HANDOFF_BRIDGE', 507); }
}

function createWorkspaceHandoff({vault, seal = vault?.seal, unseal = vault?.unseal, workspaceClient, openExternal, workspaceRoot, bridgePaths, dispatchWorkBuddy, dispatchGrok, changed=()=>{}} = {}) {
  if (!vault?.data || !Array.isArray(vault.data.profiles) || typeof vault.persist !== 'function' || typeof seal !== 'function' || typeof unseal !== 'function' || typeof workspaceClient?.cached !== 'function' || typeof openExternal !== 'function') throw new TypeError('Workspace handoff needs vault, encryption, client and desktop opener');
  if (typeof workspaceRoot !== 'string' || !path.isAbsolute(workspaceRoot) || /[\r\n\u0000]/.test(workspaceRoot)) throw new HandoffError('Codex 工作目录需要是本机绝对路径');
  let root;
  try { root = fs.realpathSync(workspaceRoot); if (!fs.statSync(root).isDirectory()) throw Error(); }
  catch { throw new HandoffError('Codex 工作目录不可用，请重新打开 SATLOOT'); }
  const hasBridge = writeBridge(root, bridgePaths);

  let records = [], conversations = [], excludedThreads = [], taskProgress = [], loadError = false;
  const progressStates = new Set(['needs_user','waiting_external','review']);
  function validateProgressRecords(rows) {
    if (!Array.isArray(rows) || rows.length > 1000) throw Error('Invalid local task progress');
    const seen = new Set();
    for (const r of rows) {
      if (!r || !UUID.test(r.id) || seen.has(r.id) || !/^[a-f\d]{64}$/.test(r.sourceKey || '') || !/^[a-f\d]{64}$/.test(r.contentHash || '') || !/^[A-Za-z0-9][A-Za-z0-9_-]{7,119}$/.test(r.idempotencyKey || '') || !progressStates.has(r.status)) throw Error('Invalid local task progress');
      seen.add(r.id);
      for (const key of ['projectId','taskId']) if (typeof r[key] !== 'string' || !/^[^\s\u0000-\u001f]{1,100}$/.test(r[key])) throw Error('Invalid task progress scope');
      if (r.threadId !== null && !UUID.test(r.threadId || '') || !Number.isSafeInteger(r.revision) || r.revision < 1 || !Number.isFinite(Date.parse(r.createdAt))) throw Error('Invalid task progress metadata');
      for (const [key,maximum] of [['result',6000],['nextAction',3000],['evidence',5000],['conversationTitle',150]]) if (typeof r[key] !== 'string' || r[key].length > maximum) throw Error('Invalid task progress text');
      if (!r.result.trim() || !r.basis || !Number.isFinite(Date.parse(r.basis.lastSyncedAt)) || !Number.isSafeInteger(r.basis.taskRevision) || r.basis.taskRevision < 1 || typeof r.basis.stale !== 'boolean') throw Error('Invalid task progress basis');
    }
  }
  const activityTracker=require('./handoff-activity.cjs').createHandoffActivity();
  const activityErrors=new Map();
  const activeRecord=r=>{const a=activityTracker.view(r.activity);return ['running','prepared','open_requested','dispatching','sent','dispatch_uncertain','grok_queued','grok_running'].includes(r.status)||!!(a&&['working','ready','queued'].includes(a.state)&&(a.activeCount>0||Date.parse(a.at)>(Date.parse(r.reportedAt)||0)));};
  const opening = new Map();
  if (vault.data.workspaceHandoffs) {
    try {
      const saved = unseal(vault.data.workspaceHandoffs);
      if (saved?.version !== 1 || !Array.isArray(saved.records) || saved.records.length > MAX_RECORDS || Buffer.byteLength(JSON.stringify(saved)) > MAX_BYTES) throw Error();
      const seen = new Set();
      for (const r of saved.records) {
        if (!r || !UUID.test(r.id) || !UUID.test(r.profileId) || seen.has(r.id) || typeof r.taskId !== 'string' || typeof r.projectId !== 'string' || !r.taskSnapshot || !r.projectSnapshot) throw Error();
        seen.add(r.id);
      }
      records = saved.records;
      conversations=saved.conversations||[];excludedThreads=saved.excludedThreads||[];
      validateProgressRecords(saved.taskProgress === undefined ? [] : saved.taskProgress);taskProgress=saved.taskProgress === undefined ? [] : saved.taskProgress;
      if(!Array.isArray(conversations)||conversations.length>200||conversations.some(c=>!c||!UUID.test(c.threadId)||typeof c.projectId!=='string'||typeof c.sourceKey!=='string'||typeof c.title!=='string')||!Array.isArray(excludedThreads)||excludedThreads.length>30||excludedThreads.some(id=>!UUID.test(id)))throw Error();
    } catch { loadError = true; }
  }
  function readable() { if (loadError) throw new HandoffError('本机交接记录无法读取，原记录已保留', 'HANDOFF_STORAGE', 507); }
  function cached() {
    const data = workspaceClient.cached();
    if (!data?.snapshot || !Array.isArray(data.snapshot.projects) || !Array.isArray(data.snapshot.tasks)) throw new HandoffError('项目工作台尚无本机记录，请先同步');
    return data;
  }
  function source(data) {
    const url = endpoint(data.connection?.url || '');
    return {url, key: digest([url, String(data.connection?.username || '')])};
  }
  function find(handoffId) {
    readable(); identifier(handoffId, '交接编号', true);
    const record = records.find(r => r.id === handoffId);
    if (!record) throw new HandoffError('没有找到这次工作台交接', 'HANDOFF_NOT_FOUND', 404);
    return record;
  }
  function checkProfile(record, profileId) {
    if (profileId !== undefined && identifier(profileId, '环境编号', true) !== record.profileId) throw new HandoffError('此交接只允许使用当时选定的环境', 'HANDOFF_PROFILE', 403);
    const profile = vault.data.profiles.find(p => p.id === record.profileId);
    if (!profile || !linkedProjectIds(cached().snapshot,profile).includes(canonicalProjectId(cached().snapshot,record.projectId))) throw new HandoffError('交接环境已移除或取消项目关联，请重新选择环境', 'HANDOFF_PROFILE', 409);
    return profile;
  }
  function progressError(message, code = 'TASK_PROGRESS_CONFLICT', status = 409) { return new HandoffError(message, code, status); }
  function progressProject(snapshot, projectId) {
    const seen = new Set();
    while (projectId && !seen.has(projectId)) {
      seen.add(projectId);
      const exact = snapshot.projects.filter(p => p.id === projectId);
      const aliases = exact.length ? exact : snapshot.projects.filter(p => Array.isArray(p.mergedProjectIds) && p.mergedProjectIds.includes(projectId));
      if (aliases.length !== 1) throw progressError('项目不存在或合并关系不明确，请核对当前工作台', 'TASK_PROGRESS_PROJECT');
      const project = aliases[0];
      if (project.id !== projectId) { projectId = project.id; continue; }
      if (!project.mergedInto) return project.id;
      projectId = project.mergedInto;
    }
    throw progressError('项目合并关系存在循环或无效目标，未保存进度', 'TASK_PROGRESS_PROJECT');
  }
  function progressRows(data, key, projectId, taskId) {
    return taskProgress.filter(r => {
      if (r.sourceKey !== key || r.taskId !== taskId) return false;
      try { return progressProject(data.snapshot,r.projectId) === projectId; } catch { return false; }
    }).slice().reverse();
  }
  function progressScope(input, data = cached()) {
    readable();
    const connection = data.connection || {};
    if (!connection.lastSyncedAt || !Number.isFinite(Date.parse(connection.lastSyncedAt)) || !connection.username) throw progressError('尚无已同步的工作台来源和缓存，请先在管理器核对工作台', 'TASK_PROGRESS_CACHE_MISSING');
    const key = source(data).key;
    if (input.expectedSourceKey !== undefined && input.expectedSourceKey !== key) throw progressError('工作台来源或账号已变化，未保存或打开任何记录，请重新读取当前任务', 'TASK_PROGRESS_SOURCE');
    const projectId = progressProject(data.snapshot,input.projectId);
    const matches = data.snapshot.tasks.filter(t => t.id === input.taskId);
    if (matches.length !== 1) throw progressError('已有任务不存在或编号不唯一，未创建新任务', 'TASK_PROGRESS_TASK');
    const task = matches[0];
    if (progressProject(data.snapshot,task.projectId) !== projectId) throw progressError('已有任务不属于所选项目，未保存进度', 'TASK_PROGRESS_PROJECT');
    if (!Number.isSafeInteger(task.revision) || task.revision < 1) throw progressError('当前任务版本无效，请核对工作台记录', 'TASK_PROGRESS_CACHE');
    const rows = progressRows(data,key,projectId,task.id);
    return {data,key,projectId,task,rows,context:{sourceKey:key,lastSyncedAt:new Date(connection.lastSyncedAt).toISOString(),taskRevision:task.revision,progressRevision:rows[0]?.revision || 0,canonicalProjectId:projectId,stale:connection.stale !== false}};
  }
  function progressPublic(record, preview = false) {
    if (!record) return null;
    const conversationAllowed = !record.threadId || !excludedThreads.includes(record.threadId);
    const result = {id:record.id,projectId:record.projectId,taskId:record.taskId,threadId:conversationAllowed ? record.threadId : null,conversationTitle:conversationAllowed ? record.conversationTitle : '',status:record.status,
      result:record.result,nextAction:record.nextAction,evidence:record.evidence,revision:record.revision,createdAt:record.createdAt,basis:structuredClone(record.basis),localOnly:true,published:false};
    if (preview) {
      result.truncated = ['result','nextAction','evidence'].some(key => result[key].length > 600);
      for (const key of ['result','nextAction','evidence']) result[key] = result[key].slice(0,600);
    }
    return result;
  }
  function listProgress(input) {
    const checked = require('./workspace-task-tools.cjs').validateMetadata('listProgress',input);
    const {context,rows} = progressScope(checked), limit = checked.limit ?? 20, offset = checked.offset ?? 0;
    return {ok:true,context,localProgress:progressPublic(rows[0]),history:rows.slice(offset,offset + limit).map(r=>progressPublic(r)),pagination:{offset,limit,total:rows.length,nextOffset:offset + limit < rows.length ? offset + limit : null}};
  }
  function progressConversation(data, projectId, key, threadId) {
    if (!threadId) return null;
    const canonical = progressProject(data.snapshot,projectId);
    // Include explicit mergedProjectIds aliases, not unrelated same-named projects.
    const choices = [...conversations,...records.filter(r => !r.client || r.client === 'codex').map(r => ({sourceKey:r.sourceKey,projectId:r.projectId,threadId:r.threadId,title:r.conversationTitle || r.taskSnapshot.title}))];
    return choices.find(c => {
      if (c.sourceKey !== key || c.threadId !== threadId || excludedThreads.includes(threadId)) return false;
      try { return progressProject(data.snapshot,c.projectId) === canonical; } catch { return false; }
    }) || null;
  }
  function recordProgress(input) {
    const checked = require('./workspace-task-tools.cjs').validateMetadata('recordProgress',input);
    const {data,key,projectId,task,rows,context} = progressScope(checked);
    const threadId = checked.threadId?.toLowerCase() || null;
    const conversation = progressConversation(data,projectId,key,threadId);
    if (threadId && !conversation) throw progressError('原会话尚未登记到当前来源及项目，未保存进度', 'TASK_PROGRESS_THREAD');
    const content = {projectId,taskId:task.id,threadId,status:checked.status,result:safeText(text(checked.result,6000,'进度',true)),nextAction:safeText(text(checked.nextAction,3000,'下一步')),evidence:safeText(text(checked.evidence,5000,'依据'))};
    const contentHash = digest(content), duplicate = rows.find(r => r.idempotencyKey === checked.idempotencyKey);
    if (duplicate && duplicate.contentHash !== contentHash && duplicate.contentHash !== digest({...content,projectId:duplicate.projectId})) throw progressError('同一幂等编号已用于不同内容，未覆盖原记录', 'TASK_PROGRESS_IDEMPOTENCY');
    const receipt = (record,wasDuplicate) => ({ok:true,duplicate:wasDuplicate,recordId:record.id,localProgress:progressPublic(wasDuplicate ? rows[0] : record),localOnly:true,published:false,taskDispatched:false,browserOpened:false,profileChanged:false});
    // Exact retries return the current latest record, never promote old content.
    if (duplicate) return receipt(duplicate,true);
    if (new Date(checked.expectedLastSyncedAt).toISOString() !== context.lastSyncedAt || checked.expectedTaskRevision !== task.revision) throw progressError('工作台缓存或任务版本已变化，未保存旧进度，请重新读取后核对', 'TASK_PROGRESS_CACHE');
    if (checked.expectedProgressRevision !== context.progressRevision) throw progressError('已有更新的本机进度，未覆盖；请先读取最新记录', 'TASK_PROGRESS_CONFLICT');
    const record = {id:randomUUID(),sourceKey:key,idempotencyKey:checked.idempotencyKey,contentHash,...content,conversationTitle:conversation ? safeText(text(conversation.title,150,'会话名称')) : '',
      revision:Math.max(0,...rows.map(r=>r.revision)) + 1,createdAt:new Date().toISOString(),basis:{lastSyncedAt:context.lastSyncedAt,taskRevision:task.revision,stale:context.stale}};
    save(records,undefined,{conversations,excludedThreads,taskProgress:[...taskProgress,record]});
    return receipt(record,false);
  }
  async function openProgressConversation(input) {
    const checked = require('./workspace-task-tools.cjs').validateMetadata('openProgressConversation',input);
    const {data,key,projectId,rows} = progressScope(checked), record = rows[0];
    if (!record || record.id !== checked.recordId) throw progressError('本机任务进度已变化，请先读取最新记录', 'TASK_PROGRESS_CONFLICT');
    if (!record.threadId || !progressConversation(data,projectId,key,record.threadId)) throw progressError('当前记录没有已登记的原会话，未打开任何会话', 'TASK_PROGRESS_THREAD');
    try { if (await openExternal('codex://threads/' + identifier(record.threadId,'原会话编号',true)) === false) throw Error(); }
    catch { throw progressError('未能请求打开原 Codex 会话，未发送任务', 'TASK_PROGRESS_OPEN',503); }
    return {ok:true,requested:true,confirmed:false,navigationOnly:true,threadId:record.threadId,taskDispatched:false,browserOpened:false,profileChanged:false};
  }
  function projectProgress(data) {
    const output = structuredClone(data);
    // Projection only: never synchronize or modify the cached server records.
    for (const task of output.snapshot?.tasks || []) {
      task.localProgress = null;
      try { const scope = progressScope({projectId:task.projectId,taskId:task.id},output);task.localProgress = progressPublic(scope.rows[0]); }
      catch (error) { if (error.code === 'HANDOFF_STORAGE') task.localProgressError = error.message; }
    }
    return output;
  }
  function summary(r) {
    return {
      id: r.id, handoffId: r.id, taskId: r.taskId, projectId: r.projectId, profileId: r.profileId,
      taskRevision: r.taskRevision, taskTitle: r.taskSnapshot.title, projectName: r.projectSnapshot.name,
      client: r.client || 'codex', history: structuredClone(r.history || []), grokMessage:r.grokMessage||'', grokSessionId:r.grokSessionId||null, dispatchMessageId: r.dispatchMessageId || null, dispatchError: r.dispatchError || '',
      profileName: r.profileName, workspaceUrl: r.workspaceUrl, status: r.status,
      createdAt: r.createdAt, updatedAt: r.updatedAt, openRequestedAt: r.openRequestedAt || null,
      reportedAt: r.reportedAt || null, threadId: r.threadId || null,
      conversationTitle:r.conversationTitle||'',conversationMode:r.conversationMode||'new',
      result: r.result || '', nextAction: r.nextAction || '', evidence: r.evidence || '',
      reportCount: r.reportCount || 0, localOnly: true, published: false,
      activity:activityTracker.view(r.activity),
      progressError:activityErrors.get(r.id)||'',
    };
  }
  function inventory(input = {}) {
    // This owner-only projection uses the manager's already loaded cache. Never
    // sync, inspect a profile, prepare a handoff, or persist while enumerating.
    const {projectId, includeArchived = false, limit = 20, offset = 0, taskLimit = 50, taskOffset = 0} = require('./workspace-task-tools.cjs').validateMetadata('inventory', input);
    readable();
    const data = cached(), snapshot = data.snapshot, connection = data.connection || {};
    const iso = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
    const time = row => [row?.updatedAt,row?.reportedAt,row?.at,row?.observedAt,row?.createdAt].map(iso).filter(Boolean).sort().at(-1) || null;
    const copyText = (value, maximum) => {
      if (typeof value !== 'string') return '';
      // Only bounded display metadata leaves this channel. Redact credentials,
      // wallet addresses, account labels and links even if pasted into a title.
      return safeText(value)
        .replace(/(?:authorization|cookie|csrf|token|session|username|account|wallet|钱包|账号|账户|助记词|私钥)\s*[=:：]\s*[^\s,;，；]+/gi, '[已隐藏]')
        .replace(/https?:\/\/[^\s<>"']+/gi, '[链接]')
        .replace(/\b(?:0x[a-f\d]{40,}|[a-f\d]{32,}|T[1-9A-HJ-NP-Za-km-z]{33}|(?:bc1|tb1)[a-z0-9]{20,}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})\b/gi, '[已隐藏]')
        .replace(/[\p{L}\p{N}.!#$%&'*+/=?^_`{|}~-]+@(?:[\p{L}\p{N}-]+\.)+[\p{L}\p{N}-]+/gu, '[账号]')
        .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, maximum);
    };
    const idOf = row => typeof row?.id === 'string' && row.id.length <= 100 && !/[\s\u0000-\u001f]/.test(row.id) ? row.id : null;
    const archived = row => !!(row.archived || row.archivedAt || row.deleted || row.deletedAt || ['archived','deleted'].includes(row.phase) || ['archived','deleted'].includes(row.status));
    const page = (total, start, size) => ({offset:start,limit:size,total,nextOffset:start + size < total ? start + size : null});
    const lastSyncedAt = iso(connection.lastSyncedAt);
    const cacheAvailable = !!lastSyncedAt;
    const response = {ok:true,localOnly:true,readOnly:true,published:false,taskDispatched:false,
      cache:{available:cacheAvailable,lastSyncedAt,stale:connection.stale !== false || !cacheAvailable,readAt:new Date().toISOString(),note:cacheAvailable ? '仅最近同步的本机缓存；未检查网站当前状态，可能已陈旧' : '尚无已同步缓存；空列表不代表工作台没有项目'},
      projects:[],pagination:page(0,offset,limit)};
    if (!cacheAvailable) return response;
    const key = source(data).key;
    const visibleProjects = snapshot.projects.filter(p => idOf(p) && !p.mergedInto && (includeArchived || !archived(p)) && (!projectId || sameProject(snapshot,p.id,projectId)))
      .slice().sort((a,b) => a.id.localeCompare(b.id));
    response.pagination = page(visibleProjects.length,offset,limit);
    response.projects = visibleProjects.slice(offset,offset + limit).map(project => {
      const rows = snapshot.tasks.filter(t => idOf(t) && sameProject(snapshot,t.projectId,project.id) && (includeArchived || !archived(t))).slice().sort((a,b) => a.id.localeCompare(b.id));
      const updates = (snapshot.updates || []).filter(u => sameProject(snapshot,u.projectId,project.id)).slice().sort((a,b) => String(time(b) || '').localeCompare(String(time(a) || '')));
      const update = updates[0], projectAt = time(project), updateAt = time(update);
      const latestStage = update && updateAt && (!projectAt || updateAt >= projectAt)
        ? {text:copyText(update.text,600),at:updateAt,source:'workspace_update'}
        : {text:copyText(project.currentState || project.phase || project.status,600),at:projectAt,source:'workspace_project'};
      return {id:project.id,name:copyText(project.name,150),status:copyText(project.phase || project.status,40),updatedAt:projectAt,latestStage,
        tasks:rows.slice(taskOffset,taskOffset + taskLimit).map(task => {
          const executions = records.filter(r => r.sourceKey === key && r.taskId === task.id && sameProject(snapshot,r.projectId,project.id)).slice().reverse().sort((a,b) => String(time(b) || '').localeCompare(String(time(a) || '')));
          const execution = executions[0], taskAt = time(task), executionAt = time(execution);
          const binding = execution ? {handoffId:execution.id,client:['codex','grok','workbuddy'].includes(execution.client || 'codex') ? execution.client || 'codex' : 'unknown',
            threadId:UUID.test(execution.threadId || '') && !excludedThreads.includes(execution.threadId) ? execution.threadId : null,
            conversationTitle:copyText(execution.conversationTitle,150),status:copyText(execution.status,40),updatedAt:executionAt} : null;
          const localProgress = progressPublic(progressRows(data,key,project.id,task.id)[0]);
          if (localProgress) {localProgress.truncated = ['result','nextAction','evidence'].some(field=>localProgress[field].length>600);for (const field of ['result','nextAction','evidence']) localProgress[field] = copyText(localProgress[field],600);localProgress.conversationTitle = copyText(localProgress.conversationTitle,150);}
          let latestStage=execution && executionAt && (!taskAt || executionAt >= taskAt)
            ? {text:copyText(execution.result || execution.status,600),at:executionAt,source:'local_handoff',status:copyText(execution.status,40)}
            : {text:copyText(task.stage || task.status,600),at:taskAt,source:'workspace_task',status:copyText(task.status,40)};
          // Only source/project/task-bound persisted progress is eligible. A
          // local note describes its own status; it never changes the cloud task.
          const progressAt=iso(localProgress?.createdAt);
          if(localProgress&&progressStates.has(localProgress.status)&&progressAt&&(!latestStage.at||progressAt>=latestStage.at))latestStage={text:copyText(localProgress.result || localProgress.status,600),at:progressAt,source:'local_progress',status:localProgress.status};
          return {id:task.id,projectId:project.id,title:copyText(task.title,300),status:copyText(task.status,40),updatedAt:taskAt,localProgress,
            latestStage,execution:binding};
        }),taskPagination:page(rows.length,taskOffset,taskLimit)};
    });
    return response;
  }
  function detail(r) {
    const currentRules=require('./execution-rules.cjs').snapshot();
    return {...summary(r), executionRules: currentRules, originalExecutionRules:structuredClone(r.executionRules||null), executionRulesUpdated:!!r.executionRules&&r.executionRules.version!==currentRules.version, previousExecution: structuredClone(r.previousExecution || null), instruction: r.instruction, taskSnapshot: structuredClone(r.taskSnapshot),
      projectSnapshot: structuredClone(r.projectSnapshot), lastSyncedAt: r.lastSyncedAt || null,
      snapshotStale: r.snapshotStale === true, prompt: composerPrompt(r)};
  }
  function save(next, profiles, routing={conversations,excludedThreads}) {
    const nextProgress = routing.taskProgress ?? taskProgress;
    try { validateProgressRecords(nextProgress); } catch { throw progressError('本机任务进度记录格式或数量超出限制，原记录保留', 'TASK_PROGRESS_STORAGE',507); }
    const payload = {version: 1, records: next, conversations:routing.conversations, excludedThreads:routing.excludedThreads,taskProgress:nextProgress};
    if (next.length > MAX_RECORDS || Buffer.byteLength(JSON.stringify(payload)) > MAX_BYTES) throw new HandoffError('本机交接记录已达到容量上限，请先保留或整理历史记录', 'HANDOFF_LIMIT', 413);
    const sealed = seal(payload), previous = vault.data.workspaceHandoffs, previousProfiles = vault.data.profiles;
    vault.data.workspaceHandoffs = sealed;
    if (profiles) vault.data.profiles = profiles;
    try { vault.persist(); }
    catch {
      if (previous === undefined) delete vault.data.workspaceHandoffs; else vault.data.workspaceHandoffs = previous;
      vault.data.profiles = previousProfiles;
      throw new HandoffError('本机交接记录未能保存，尚未开始执行', 'HANDOFF_STORAGE', 507);
    }
    records = next;
    taskProgress = nextProgress;
    conversations=routing.conversations;excludedThreads=routing.excludedThreads;
    try{changed();}catch{}
  }
  function composerUrl(prompt) {
    const url = new URL('codex://new');
    url.searchParams.set('prompt', prompt); url.searchParams.set('path', root);
    return url.href;
  }
  function composerPrompt(record) {
    let taskBudget = 216, profileBudget = 108;
    const instructions = `交接编号 handoffId=${record.id}。先用 workspace_task 读取详情；浏览器仅用 workspace_task_browser(handoffId,tool,arguments)，不传 profileId/projectId。开始及关键步骤用 workspace_task_report 回报进度；结束时同工具 release，再回传结果。${hasBridge ? '工具缺失请读工作目录 .satloot-bridge.json。' : ''}`;
    for (;;) {
      const task = composerName(record.taskSnapshot.title, '未命名任务', taskBudget);
      const profile = composerName(record.profileName, '所选环境', profileBudget);
      const prompt = `请帮我处理任务「${task}」，使用环境「${profile}」。进度和问题就在当前 Codex 对话沟通。\n\n${instructions}`;
      if (Buffer.byteLength(composerUrl(prompt)) < MAX_URL) return prompt;
      if (taskBudget > 45 && taskBudget >= profileBudget) taskBudget -= 9;
      else if (profileBudget > 36) profileBudget -= 9;
      else if (taskBudget > 45) taskBudget -= 9;
      else throw new HandoffError('Codex 工作目录过长，无法安全打开交接，请使用较短的本机目录', 'HANDOFF_URL', 413);
    }
  }
  function launchUrl(record) {
    if (record.threadId) return 'codex://threads/' + identifier(record.threadId, 'Codex 对话编号', true);
    return composerUrl(composerPrompt(record));
  }
  function conversationRows(projectId,key){
    const rows=new Map(conversations.filter(c=>sameProject(cached().snapshot,c.projectId,projectId)&&c.sourceKey===key&&!excludedThreads.includes(c.threadId)).map(c=>[c.threadId,{...c}]));
    for(const r of records)if(sameProject(cached().snapshot,r.projectId,projectId)&&r.sourceKey===key&&r.client!=='grok'&&r.client!=='workbuddy'&&r.threadId&&!excludedThreads.includes(r.threadId)&&!rows.has(r.threadId))rows.set(r.threadId,{threadId:r.threadId,title:r.conversationTitle||r.taskSnapshot.title,makeDefault:false});
    return [...rows.values()].map(({threadId,title,makeDefault})=>({threadId,title,makeDefault:makeDefault===true}));
  }
  function conversationsList({projectId}={}){
    readable();identifier(projectId,'项目编号');const data=cached();
    if(!data.snapshot.projects.some(p=>p.id===projectId))throw new HandoffError('项目尚未同步','HANDOFF_PROJECT',404);
    return {ok:true,conversations:conversationRows(projectId,source(data).key)};
  }
  function setConversation({projectId,threadId,title,makeDefault=false,exclude=false}={}){
    readable();threadId=identifier(threadId,'Codex 对话编号',true);
    if(typeof makeDefault!=='boolean'||typeof exclude!=='boolean')throw new HandoffError('会话设置不正确');
    if(exclude){
      const excluded=[...new Set([...excludedThreads,threadId])];if(excluded.length>30)throw new HandoffError('排除会话数量已达上限');
      const at=new Date().toISOString(),next=records.map(r=>r.threadId===threadId?{...r,threadId:null,conversationTitle:'',updatedAt:at,history:[...(r.history||[]),{at,status:'conversation_changed',text:'已移除浏览器开发会话关联，执行结果和历史保留'}]}:r);
      save(next,undefined,{conversations:conversations.filter(c=>c.threadId!==threadId),excludedThreads:excluded});
      return {ok:true,excluded:true,threadId,taskDispatched:false};
    }
    if(excludedThreads.includes(threadId))throw new HandoffError('浏览器开发会话不接收项目执行任务','HANDOFF_THREAD_ROLE',409);
    identifier(projectId,'项目编号');const data=cached(),key=source(data).key;
    if(!data.snapshot.projects.some(p=>p.id===projectId))throw new HandoffError('项目尚未同步','HANDOFF_PROJECT',404);
    title=safeText(text(title,150,'会话名称',true));
    const next=conversations.filter(c=>!(c.sourceKey===key&&sameProject(cached().snapshot,c.projectId,projectId)&&c.threadId===threadId)).map(c=>makeDefault&&c.sourceKey===key&&sameProject(cached().snapshot,c.projectId,projectId)?{...c,makeDefault:false}:c);
    next.push({sourceKey:key,projectId,threadId,title,makeDefault:makeDefault===true});if(next.length>200)throw new HandoffError('项目会话数量已达上限');
    save(records,undefined,{conversations:next,excludedThreads});return {ok:true,conversation:{threadId,title,makeDefault:makeDefault===true},taskDispatched:false};
  }
  function route({handoffId,threadId}={}){
    const record=find(handoffId);checkProfile(record);
    if(record.client&&record.client!=='codex')throw new HandoffError('请先明确交给 Codex 续做','HANDOFF_CLIENT',409);
    threadId=identifier(threadId,'Codex 对话编号',true);
    const target=conversationRows(record.projectId,record.sourceKey).find(c=>c.threadId===threadId);
    if(!target)throw new HandoffError('请选择这个项目已关联的执行会话','HANDOFF_THREAD_ROLE',409);
    const at=new Date().toISOString(),updated={...record,threadId,conversationTitle:target.title,conversationMode:'existing',updatedAt:at,history:[...(record.history||[]),{at,status:'conversation_changed',text:'执行会话已改为「'+target.title+'」，未发送或重做任务'}]};
    save(records.map(r=>r.id===record.id?updated:r));return {ok:true,handoff:summary(updated),taskDispatched:false};
  }
  function prepare({taskId, projectId, profileId, instruction, taskRevision, client='codex', conversationMode='project', conversationThreadId,expectedSourceKey,expectedLastSyncedAt,idempotencyKey} = {}) {
    const ownerRequest = expectedSourceKey !== undefined || expectedLastSyncedAt !== undefined || idempotencyKey !== undefined;
    if(ownerRequest)require('./workspace-task-tools.cjs').validateMetadata('prepare',{taskId,projectId,profileId,instruction,taskRevision,client,conversationMode,conversationThreadId,expectedSourceKey,expectedLastSyncedAt,idempotencyKey});
    if(!['codex','workbuddy','grok'].includes(client))throw new HandoffError('请选择 Codex、WorkBuddy 或 Grok Build');
    readable(); identifier(taskId, '任务编号'); identifier(profileId, '环境编号', true);
    const data = cached(), currentSource = source(data);
    if(ownerRequest){
      if(expectedSourceKey!==currentSource.key)throw new HandoffError('工作台来源或账号已变化，请重新读取并核对','HANDOFF_SOURCE',409);
      if(!data.connection?.lastSyncedAt || Date.parse(expectedLastSyncedAt)!==Date.parse(data.connection.lastSyncedAt))throw new HandoffError('工作台缓存已变化，请重新读取后准备交接','HANDOFF_STALE',409);
    }
    const task = data.snapshot.tasks.find(t => t.id === taskId);
    if (!task) throw new HandoffError('任务尚未同步到本机，请先刷新工作台', 'HANDOFF_TASK', 404);
    projectId = identifier(projectId ?? task.projectId, '项目编号');
    const project = data.snapshot.projects.find(p => p.id === projectId);
    if (!project || task.projectId !== projectId) throw new HandoffError('任务与所选项目不匹配', 'HANDOFF_PROJECT', 409);
    if(ownerRequest&&(project.mergedInto||canonicalProjectId(data.snapshot,projectId)!==projectId))throw new HandoffError('请选择任务当前所属的规范项目','HANDOFF_PROJECT',409);
    if (!Number.isSafeInteger(task.revision) || task.revision < 1 || (taskRevision !== undefined && taskRevision !== task.revision)) throw new HandoffError('任务版本发生变化，请刷新后再交给 Codex', 'HANDOFF_STALE', 409);
    if (['done', 'cancelled'].includes(task.status)) throw new HandoffError('这项任务已经结束，请先明确下一项任务', 'HANDOFF_TASK', 409);
    const profile = vault.data.profiles.find(p => p.id === profileId);
    if (!profile) throw new HandoffError('所选浏览器环境不存在', 'HANDOFF_PROFILE', 404);
    const taskSnapshot = {...fields(task, {title: 300, goal: 5000, acceptance: 3000, note: 5000, evidence: 5000, status: 30, priority: 20, due: 10}), id: task.id, projectId, revision: task.revision};
    const projectSnapshot = {...fields(project, {name: 150, goal: 1000, currentState: 3000, nextAction: 3000, blockers: 2000}), id: projectId};
    const extra = safeText(text(instruction, 3000, '补充说明'));
    if(!['project','existing','new'].includes(conversationMode))throw new HandoffError('会话选择不正确');
    let conversation=null;
    if(client==='codex'){
      const choices=conversationRows(projectId,currentSource.key);
      if(conversationMode==='existing')conversation=choices.find(c=>c.threadId===conversationThreadId);
      else if(conversationMode==='project'){
        const previous=records.slice().reverse().find(r=>r.taskId===taskId&&sameProject(cached().snapshot,r.projectId,projectId)&&r.sourceKey===currentSource.key&&r.threadId&&!excludedThreads.includes(r.threadId)&&(!r.client||r.client==='codex'));
        conversation=choices.find(c=>c.threadId===previous?.threadId)||choices.find(c=>c.makeDefault);
      }
      if(conversationMode==='existing'&&!conversation)throw new HandoffError('请选择项目内已关联的会话','HANDOFF_THREAD_ROLE',409);
    }
    const requestHash=ownerRequest?digest([currentSource.key,Date.parse(expectedLastSyncedAt),taskId,projectId,profileId,taskRevision,client,conversationMode,conversation?.threadId,extra]):null;
    if(ownerRequest){
      const previous=records.find(r=>r.sourceKey===currentSource.key&&r.ownerPrepareKey===idempotencyKey);
      if(previous){
        if(previous.ownerPrepareHash!==requestHash)throw new HandoffError('同一交接请求编号的内容已变化，请先核对原交接','HANDOFF_IDEMPOTENCY',409);
        checkProfile(previous);return {ok:true,duplicate:true,localOnly:true,published:false,taskDispatched:false,handoff:detail(previous)};
      }
    }
    const fingerprint = digest([currentSource.key, profileId, taskSnapshot, projectSnapshot, extra, client,conversationMode,conversation?.threadId||null]);
    const duplicate = records.find(r => r.fingerprint === fingerprint && activeRecord(r));
    if (duplicate) {
      checkProfile(duplicate);
      if(ownerRequest){
        if(duplicate.ownerPrepareKey&&duplicate.ownerPrepareKey!==idempotencyKey)throw new HandoffError('本机已有相同交接，请核对原请求编号，避免重复准备','HANDOFF_IDEMPOTENCY',409);
        if(!duplicate.ownerPrepareKey){const adopted={...duplicate,ownerPrepareKey:idempotencyKey,ownerPrepareHash:requestHash};save(records.map(r=>r.id===duplicate.id?adopted:r));return {ok:true,duplicate:true,localOnly:true,published:false,taskDispatched:false,handoff:detail(adopted)};}
      }
      return {ok: true, duplicate: true,...(ownerRequest?{localOnly:true,published:false,taskDispatched:false}:{}),handoff: detail(duplicate)};
    }
    const now = new Date().toISOString();
    const record = {id: randomUUID(), executionRules:require('./execution-rules.cjs').snapshot(), client, taskId, projectId, profileId, taskRevision: task.revision,
      threadId:conversation?.threadId||null,conversationTitle:conversation?.title||'',conversationMode,
      taskSnapshot, projectSnapshot, profileName: safeText(text(profile.name, 100, '环境名称')),
      instruction: extra, workspaceUrl: currentSource.url, sourceKey: currentSource.key, fingerprint,
      lastSyncedAt: data.connection?.lastSyncedAt || null, snapshotStale: data.connection?.stale !== false,
      ...(ownerRequest?{ownerPrepareKey:idempotencyKey,ownerPrepareHash:requestHash}:{}),createdAt: now, updatedAt: now, status: 'prepared', reportCount: 0, history:[{at:now,status:'prepared',text:'任务与环境快照已加密保存'}]};
    launchUrl(record); // Validate before changing associations or persistent state.
    const staged = {data: {...vault.data, profiles: vault.data.profiles.map(p => p.id === profileId ? {...p} : p)}, persist() {}};
    bindProject(staged, data.snapshot, {profileId, projectId});
    save([...records, record], staged.data.profiles);
    return {ok: true, duplicate: false,...(ownerRequest?{localOnly:true,published:false,taskDispatched:false}:{}),handoff: detail(record)};
  }
  async function open({handoffId} = {}) {
    if (opening.has(handoffId)) return opening.get(handoffId);
    const work = (async () => {
      const record = find(handoffId);
      if(record.client==='grok'){
        checkProfile(record);
        if(['grok_queued','grok_running','dispatching'].includes(record.status))return {ok:true,accepted:true,requested:true,handoff:summary(record)};
        if(record.status!=='prepared')throw new HandoffError('本次 Grok 任务已有结果，请查看记录后准备后续任务','HANDOFF_FINISHED',409);
        if(typeof dispatchGrok!=='function')throw new HandoffError('Grok Build 派发接口不可用');
        const data=cached(),task=data.snapshot.tasks.find(t=>t.id===record.taskId);
        if(source(data).key!==record.sourceKey||!task||task.revision!==record.taskRevision)throw new HandoffError('任务或来源已变化，请重新准备派发','HANDOFF_STALE',409);
        const update=event=>{const current=find(handoffId),now=new Date().toISOString();
          const updated={...current,status:FINAL_REPORT_STATES.has(current.status)?current.status:event.status,updatedAt:now,grokSessionId:event.sessionId||current.grokSessionId||null,
            ...(typeof event.message==='string'?{grokMessage:safeText(event.message).slice(-6000)}:{}),
            history:event.recordHistory===false?(current.history||[]):[...(current.history||[]),{at:now,status:event.status,text:safeText(event.text||'').slice(0,500)}]};save(records.map(r=>r.id===handoffId?updated:r));};
        update({status:'dispatching',text:'正在安排 Grok Build 执行'});
        try{const receipt=dispatchGrok({handoffId,profileId:record.profileId,onUpdate:update,onFinish:result=>{
          const current=find(handoffId);
          if(FINAL_REPORT_STATES.has(current.status))return;
          report({handoffId,status:result.error?'failed':'needs_user',result:result.error||('Grok 会话已结束，但尚未收到任务验收回报。'+(result.text?'\n'+result.text:'')),nextAction:result.error?'核对 Grok 登录、网络或额度后再安排后续任务':'核对实际结果后继续，不自动重复执行'});
        }});if(find(handoffId).status==='dispatching')update({status:receipt.queued?'grok_queued':'grok_running',text:receipt.queued?'任务等待可用执行名额，最多同时执行 3 个 Grok 会话':'Grok Build 正在建立后台会话'});return {ok:true,accepted:true,requested:true,queued:find(handoffId).status==='grok_queued',handoff:summary(find(handoffId)),jobId:receipt.messageId};}
        catch(error){const now=new Date().toISOString(),current=find(handoffId);save(records.map(r=>r.id===handoffId?{...current,status:'prepared',dispatchError:safeText(error.message),updatedAt:now}:r));throw error;}
      }
      if(record.client==='workbuddy'){
        checkProfile(record);
        if(record.status==='sent')return {ok:true,requested:true,accepted:true,confirmed:false,handoff:summary(record),handoffId};
        if(['dispatching','dispatch_uncertain'].includes(record.status))throw new HandoffError('上次发送结果不明，请先在 WorkBuddy 核对；已阻止重复发送','HANDOFF_UNCERTAIN',409);
        if(record.status!=='prepared')throw new HandoffError('本次任务已有结果，请查看记录或交给 Codex 续做','HANDOFF_FINISHED',409);
        if(typeof dispatchWorkBuddy!=='function')throw new HandoffError('WorkBuddy 派发接口不可用');
        const data=cached(),currentSource=source(data),task=data.snapshot.tasks.find(t=>t.id===record.taskId);
        if(currentSource.key!==record.sourceKey||!task||task.projectId!==record.projectId||task.revision!==record.taskRevision)throw new HandoffError('任务或来源已变化，请重新准备派发','HANDOFF_STALE',409);
        const at=new Date().toISOString();
        save(records.map(r=>r.id===handoffId?{...r,status:'dispatching',updatedAt:at,history:[...(r.history||[]),{at,status:'dispatching',text:'正在请求 WorkBuddy 接收任务'}]}:r));
        let receipt;
        try{receipt=await dispatchWorkBuddy({handoffId});}
        catch(error){const current=find(handoffId),status=error.notSent?'prepared':'dispatch_uncertain',now=new Date().toISOString();
          save(records.map(r=>r.id===handoffId?{...current,status,dispatchError:safeText(error.message).slice(0,1000),updatedAt:now,history:[...(current.history||[]),{at:now,status,text:safeText(error.message).slice(0,1000)}]}:r));throw error;}
        const current=find(handoffId),now=new Date().toISOString(),updated={...current,status:current.status==='dispatching'?'sent':current.status,dispatchMessageId:receipt.messageId,dispatchError:'',updatedAt:now,history:[...(current.history||[]),{at:now,status:'sent',text:'WorkBuddy 已确认接收；执行结果仍待回报'}]};
        try{save(records.map(r=>r.id===handoffId?updated:r));}catch{throw new HandoffError('WorkBuddy 已接收，但本机保存回执失败；请勿重复派发','HANDOFF_STORAGE',507);}
        return {ok:true,requested:true,accepted:true,confirmed:false,handoff:summary(updated),handoffId};
      }
      // Existing threads are navigation only, including historical records whose
      // environment was later archived. Browser tools still enforce the binding.
      if (record.threadId&&excludedThreads.includes(record.threadId))throw new HandoffError('浏览器开发会话不接收项目执行任务，请选择项目会话','HANDOFF_THREAD_ROLE',409);
      if (!record.threadId||['prepared','open_requested'].includes(record.status)) {
        checkProfile(record);
        if (!['prepared', 'open_requested'].includes(record.status)) throw new HandoffError('本次交接已有结果但尚未关联 Codex 对话，请在原对话继续或重新准备任务', 'HANDOFF_FINISHED', 409);
        const data = cached(), currentSource = source(data), task = data.snapshot.tasks.find(t => t.id === record.taskId);
        if (currentSource.key !== record.sourceKey || !task || task.projectId !== record.projectId || task.revision !== record.taskRevision) throw new HandoffError('工作台来源或任务已变化，请重新准备交接', 'HANDOFF_STALE', 409);
      }
      try { if (await openExternal(launchUrl(record)) === false) throw Error(); }
      catch { throw new HandoffError('未能请求打开 Codex，请确认桌面应用已安装后重试', 'HANDOFF_OPEN', 503); }
      const current = find(handoffId), now = new Date().toISOString();
      // Navigating to an existing conversation neither sends nor reopens a task.
      if(current.threadId&&!['prepared','open_requested'].includes(current.status))return {ok:true,requested:true,confirmed:false,navigationOnly:true,handoffId,handoff:summary(current)};
      const updated = {...current, openRequestedAt: now, updatedAt: now,
        status: REPORT_STATES.has(current.status) ? current.status : 'open_requested', history:[...(current.history||[]),{at:now,status:'open_requested',text:current.threadId?'已打开所选项目会话，等待粘贴并发送本次任务':'已准备 Codex 对话，等待用户发送'}]};
      try { save(records.map(r => r.id === handoffId ? updated : r)); }
      catch (error) { error.requested = true; error.confirmed = false; throw error; }
      return {ok: true, requested: true, confirmed: false, requiresSend:true, handoffId, handoff: summary(updated)};
    })();
    opening.set(handoffId, work);
    try { return await work; } finally { opening.delete(handoffId); }
  }
  function list({taskId} = {}) {
    readable(); if (taskId !== undefined) identifier(taskId, '任务编号');
    return {handoffs: records.filter(r => taskId === undefined || r.taskId === taskId).slice().reverse().map(summary)};
  }
  function get({handoffId, profileId} = {}) {
    const record = find(handoffId); checkProfile(record, profileId);
    // Only related executions for this exact task, revision, source and environment.
    // Reading these records does not claim a task or start a browser.
    const relatedHandoffs=records.filter(r=>r.id!==record.id&&r.taskId===record.taskId&&r.taskRevision===record.taskRevision&&r.profileId===record.profileId&&r.projectId===record.projectId&&r.sourceKey===record.sourceKey)
      .sort((a,b)=>Date.parse(b.createdAt)-Date.parse(a.createdAt)).slice(0,30).map(summary);
    return {ok: true, handoff: detail(record), relatedHandoffs};
  }
  function report({handoffId, profileId, status = 'review', result, nextAction, evidence, threadId} = {}) {
    const record = find(handoffId); checkProfile(record, profileId);
    if (!REPORT_STATES.has(status)) throw new HandoffError('回报状态只支持进行中、等待本人、待核对或失败');
    const incoming = {status, result: safeText(text(result, 6000, '执行结果', true)),
      nextAction: safeText(text(nextAction, 3000, '下一步')), evidence: safeText(text(evidence, 5000, '结果依据'))};
    if (threadId !== undefined) threadId = identifier(threadId, 'Codex 对话编号', true);
    if(threadId&&excludedThreads.includes(threadId))throw new HandoffError('浏览器开发会话不接收项目执行任务','HANDOFF_THREAD_ROLE',409);
    if (record.threadId && threadId && record.threadId !== threadId) throw new HandoffError('本次交接已经关联其他 Codex 对话', 'HANDOFF_THREAD', 409);
    const reportHash = digest(incoming), duplicate = reportHash === record.reportHash;
    if (duplicate && (!threadId || record.threadId === threadId)) return {ok: true, duplicate: true, localOnly: true, published: false, handoff: summary(record)};
    const now = new Date().toISOString(), updated = {...record, ...incoming,
      threadId: record.threadId || threadId || null, reportHash, reportedAt: duplicate ? record.reportedAt : now,
      updatedAt: now, reportCount: (record.reportCount || 0) + (duplicate ? 0 : 1), history:duplicate?(record.history||[]):[...(record.history||[]),{at:now,...incoming}]};
    save(records.map(r => r.id === handoffId ? updated : r));
    return {ok: true, duplicate, localOnly: true, published: false, handoff: summary(updated)};
  }
  function historyDetail({handoffId}={}){return {ok:true,handoff:detail(find(handoffId))};}
  function activity(event){
    const record=find(event.handoffId);if((record.client||'codex')!=='codex')return;
    if(event.profileId!==record.profileId||event.projectId!==record.projectId)throw new HandoffError('任务进度与交接范围不一致','HANDOFF_SCOPE',403);
    try{const next=activityTracker.next(record.activity,event),updated={...record,activity:next,updatedAt:next.at};
    save(records.map(r=>r.id===record.id?updated:r));activityErrors.delete(record.id);}
    catch(error){activityErrors.set(record.id,'本机操作进度暂未保存，请查看执行会话；页面操作结果仍需核对。');try{changed();}catch{}throw error;}
  }
  function continueCodex({handoffId}={}){
    const original=find(handoffId);checkProfile(original);
    if(original.status!=='prepared'&&original.status!=='open_requested'&&activeRecord(original))throw new HandoffError('请先结束或核对当前执行任务，再安排后续任务，避免重复执行','HANDOFF_ACTIVE',409);
    const prepared=prepare({taskId:original.taskId,projectId:original.projectId,profileId:original.profileId,instruction:original.instruction,client:'codex'});
    const next=find(prepared.handoff.id);
    const updated={...next,parentHandoffId:original.id,previousExecution:{client:original.client||'codex',taskSnapshot:structuredClone(original.taskSnapshot),status:original.status,result:original.result||'',nextAction:original.nextAction||'',evidence:original.evidence||'',history:structuredClone(original.history||[])}};
    save(records.map(r=>r.id===next.id?updated:r));
    return {ok:true,handoff:detail(updated)};
  }
  return {prepare, open, list, get, report, activity, continueCodex, historyDetail,conversations:conversationsList,setConversation,route,inventory,listProgress,recordProgress,openProgressConversation,projectProgress};
}

module.exports = {createWorkspaceHandoff, HandoffError};
