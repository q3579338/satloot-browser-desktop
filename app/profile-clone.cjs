'use strict';
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const crypto = require('node:crypto');
const {Transform} = require('node:stream');
const {pipeline} = require('node:stream/promises');
const {promisify} = require('node:util');
const execFile = promisify(require('node:child_process').execFile);
const {checkId, validateEntryName} = require('./core.cjs');
const {fingerprintConfig} = require('./fingerprint.cjs');

// Copy the complete browser profile (including Local State and cookie DBs),
// extension code/storage and user files. Manager backups and live AI leases
// belong to the source, not to a second executor of the same task.
const PAYLOAD = new Set(['browser', 'extensions', 'Downloads', 'Transfers',
  '.native-session.json', '.pending-cookies.enc', '.portable-cookies.enc', '.ai-tasks.enc']);
const fail = (message, code = 'PROFILE_COPY_FAILED') => Object.assign(Error(message), {code});
const stamp = stat => [stat.size, stat.mtimeMs, stat.ctimeMs, stat.ino, stat.dev];
const samePath = (a, b) => process.platform === 'win32'
  ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b);
async function exists(file) { try { await fsp.lstat(file); return true; } catch (e) { if(e.code === 'ENOENT')return false; throw e; } }
async function realDirectory(folder) {
  const stat = await fsp.lstat(folder);
  if(!stat.isDirectory() || stat.isSymbolicLink() || !samePath(await fsp.realpath(folder), folder))
    throw fail('环境路径包含链接，未复制或修改原环境', 'PROFILE_COPY_PATH');
}
function targetInside(vault, folder, targetId) {
  const parent = path.join(path.resolve(vault.root), 'profiles');
  if(!samePath(path.dirname(folder), parent) || ![targetId, '.copy-' + targetId].includes(path.basename(folder)))
    throw fail('副本目录不正确，已停止操作', 'PROFILE_COPY_PATH');
}

async function assertProfileStopped(folder, profileId) {
  if(process.platform !== 'win32')throw fail('完整复制目前仅支持 Windows 本机环境', 'PROFILE_COPY_PLATFORM');
  // Fixed code; paths are data, never interpolated into the PowerShell source.
  const script = "$ErrorActionPreference='Stop'; $root=$env:SATLOOT_COPY_SOURCE.Replace('/','\\'); $profilePattern='--profile[=\\s]+[\"'']?'+[regex]::Escape($env:SATLOOT_COPY_PROFILE)+'(?:[\"''\\s]|$)'; $rows=@(Get-CimInstance Win32_Process -Filter \"Name='chrome.exe' OR Name='SATLOOT Browser.exe' OR Name='electron.exe'\"); $owned=@($rows|Where-Object{$_.CommandLine -and ($_.CommandLine.Replace('/','\\').IndexOf($root,[StringComparison]::OrdinalIgnoreCase) -ge 0 -or $_.CommandLine -match $profilePattern)}); [Console]::Out.Write($owned.Count)";
  let output;
  try { output = await execFile('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script],
    {windowsHide:true, timeout:15000, env:{...process.env, SATLOOT_COPY_SOURCE:folder, SATLOOT_COPY_PROFILE:profileId}, maxBuffer:4096}); }
  catch { throw fail('暂时无法确认原环境已关闭，请稍后重试；未复制数据', 'PROFILE_COPY_PROCESS_CHECK'); }
  if(!/^\d+$/.test(output.stdout.trim()))throw fail('未能确认原环境的运行状态', 'PROFILE_COPY_PROCESS_CHECK');
  if(Number(output.stdout.trim()))throw fail('原环境仍有浏览器进程，请正常关闭后再完整复制', 'PROFILE_COPY_RUNNING');
}

async function inventory(source) {
  if(!await exists(source))return [];
  await realDirectory(source);
  const entries = [];
  async function visit(relative, depth) {
    if(depth > 100)throw fail('环境目录层级过深，未登记副本', 'PROFILE_COPY_PATH');
    const file = path.join(source, relative), stat = await fsp.lstat(file);
    if(stat.isSymbolicLink() || (!stat.isDirectory() && stat.nlink > 1))throw fail('环境含链接文件，未复制或修改原环境', 'PROFILE_COPY_PATH');
    if(!samePath(await fsp.realpath(file), file))throw fail('环境路径发生变化，已停止复制', 'PROFILE_COPY_PATH');
    entries.push({relative, directory:stat.isDirectory(), stamp:stamp(stat), size:stat.size});
    if(stat.isDirectory()) {
      for(const name of (await fsp.readdir(file)).sort()) {
        // Runtime locks are not session data; carrying them across would make
        // the independent directory look owned by the original process.
        if(relative.split(path.sep)[0] === 'browser' && /^(Singleton.*|LOCK|lockfile|DevToolsActivePort)$/i.test(name))continue;
        validateEntryName(name);
        await visit(path.join(relative, name), depth + 1);
      }
    } else if(!stat.isFile())throw fail('环境含不支持的文件类型，未登记副本', 'PROFILE_COPY_PATH');
  }
  for(const name of (await fsp.readdir(source)).filter(name => PAYLOAD.has(name)).sort())await visit(name, 0);
  return entries;
}
async function digest(file) {
  const hash = crypto.createHash('sha256');
  for await(const data of fs.createReadStream(file))hash.update(data);
  return hash.digest('hex');
}
async function copyVerifiedFile(from, to, entry, progress) {
  const before = await fsp.lstat(from);
  if(before.isSymbolicLink() || before.nlink > 1 || !before.isFile() || JSON.stringify(stamp(before)) !== JSON.stringify(entry.stamp)
      || !samePath(await fsp.realpath(from), from))throw fail('复制时原环境文件发生变化，请关闭环境后重试', 'PROFILE_COPY_CHANGED');
  const hash = crypto.createHash('sha256');
  const counter = new Transform({transform(bytes, encoding, callback) { hash.update(bytes); progress(bytes.length); callback(null, bytes); }});
  await pipeline(fs.createReadStream(from), counter, fs.createWriteStream(to, {flags:'wx', mode:0o600}));
  if(await digest(to) !== hash.digest('hex'))throw fail('副本文件校验未通过，未登记副本', 'PROFILE_COPY_INTEGRITY');
  if(JSON.stringify(stamp(await fsp.lstat(from))) !== JSON.stringify(entry.stamp))throw fail('复制时原环境文件发生变化，未登记副本', 'PROFILE_COPY_CHANGED');
}
async function copyTabsOnly(from, stage, entry, progress, seal, unseal) {
  if(typeof seal !== 'function' || typeof unseal !== 'function' || entry.size > 32*1024*1024)
    throw fail('标签页记录暂时无法迁入，未登记不完整的副本', 'PROFILE_COPY_TABS');
  // This record contains page metadata and task leases, not the credential
  // vault. Preserve page locations with new IDs; never copy active jobs.
  let state;
  try { state = unseal(await fsp.readFile(from, 'utf8')); }
  catch { throw fail('标签页记录无法读取，原环境保留', 'PROFILE_COPY_TABS'); }
  if(state?.version !== 1 || !Array.isArray(state.tabs))throw fail('标签页记录格式不正确，原环境保留', 'PROFILE_COPY_TABS');
  require('./agent-state.cjs').importAgentState(stage, {version:1, tasks:[],
    tabs:state.tabs.map(tab=>({...tab,id:crypto.randomUUID()}))}, seal);
  progress(entry.size);
}
function sourceMetadata(vault, sourceId) {
  const profile = vault.data.profiles.find(p => p.id === sourceId);
  if(!profile)throw fail('原环境不存在', 'PROFILE_COPY_SOURCE');
  return structuredClone({profile, recipes:vault.data.recipes?.[sourceId],
    automationSecrets:vault.data.automationSecrets?.[sourceId],sitePasswordBindings:vault.data.sitePasswordBindings?.[sourceId], walletIdentity:vault.data.walletIdentities?.[sourceId]});
}

async function cloneProfile({vault, sourceId, name, seal, unseal, ensureStopped = assertProfileStopped, onProgress = () => {}, copyFile = copyVerifiedFile}) {
  checkId(sourceId);
  if(typeof name !== 'string' || !name.trim() || name.trim().length > 80)throw fail('请填写 1–80 个字的副本名称', 'INVALID_ARGUMENT');
  const snapshot = sourceMetadata(vault, sourceId), source = vault.folder(sourceId);
  if(snapshot.profile.fingerprint?.mode === 'privacy')throw fail('旧 Brave 内核已移除，不能复制为其他内核；原资料保留', 'PROFILE_COPY_ENGINE');
  const targetId = crypto.randomUUID(), target = vault.folder(targetId), stage = path.join(vault.root, 'profiles', '.copy-' + targetId);
  targetInside(vault, target, targetId); targetInside(vault, stage, targetId);
  await realDirectory(vault.root);
  await fsp.mkdir(path.join(vault.root, 'profiles'), {recursive:true});
  await realDirectory(path.join(vault.root, 'profiles'));
  if(await exists(target) || await exists(stage))throw fail('副本目录已存在，未覆盖任何环境');
  await ensureStopped(source, sourceId);
  onProgress({phase:'scanning', label:'正在整理完整环境数据', files:0, bytes:0});
  const entries = await inventory(source), files = entries.filter(e => !e.directory), totalBytes = files.reduce((n,e) => n + e.size, 0);
  const progress = {phase:'copying', label:'正在复制并校验环境数据', files:0, totalFiles:files.length, bytes:0, totalBytes};
  let owned = null, committed = false, lastProgress = 0;
  const notify = force => { if(force || Date.now() - lastProgress >= 250) {lastProgress = Date.now();onProgress({...progress});} };
  try {
    await fsp.mkdir(stage); owned = stage; notify(true);
    for(const entry of entries) {
      const to = path.join(stage, entry.relative);
      if(entry.directory)await fsp.mkdir(to, {recursive:true});
      else {
        const tick = bytes => {progress.bytes += bytes; notify(false);};
        if(entry.relative === '.ai-tasks.enc')await copyTabsOnly(path.join(source,entry.relative), stage, entry, tick, seal, unseal);
        else await copyFile(path.join(source, entry.relative), to, entry, tick);
        progress.files++; notify(false);
      }
    }
    onProgress({...progress, phase:'verifying', label:'正在确认副本完整性'});
    await ensureStopped(source, sourceId);
    if(JSON.stringify(await inventory(source)) !== JSON.stringify(entries))throw fail('复制期间原环境的数据发生变化，请关闭后重试', 'PROFILE_COPY_CHANGED');
    if(JSON.stringify(sourceMetadata(vault, sourceId)) !== JSON.stringify(snapshot))throw fail('复制期间原环境配置发生变化，请重试', 'PROFILE_COPY_CHANGED');
    if(await exists(target))throw fail('副本目录已存在，未覆盖任何环境');
    await fsp.rename(stage, target); owned = target;
    // All awaits finish before committing; merge into the latest library so a
    // second environment's unrelated edits are never overwritten.
    if(JSON.stringify(sourceMetadata(vault, sourceId)) !== JSON.stringify(snapshot))throw fail('原环境配置已变化，未登记副本', 'PROFILE_COPY_CHANGED');
    const createdAt = new Date().toISOString();
    const profile = {...snapshot.profile, id:targetId, name:name.trim(), createdAt, updatedAt:createdAt,
      fingerprint:fingerprintConfig(snapshot.profile.fingerprint, sourceId),
      clonedFrom:{profileId:sourceId, method:'full-local-copy', createdAt}};
    const candidate = {...vault.data, profiles:[...vault.data.profiles, profile]};
    if(snapshot.recipes)candidate.recipes = {...vault.data.recipes, [targetId]:snapshot.recipes.map(recipe => ({...recipe,
      id:crypto.randomUUID(), ...(Object.hasOwn(recipe,'profileId')?{profileId:targetId}:{}), updatedAt:createdAt}))};
    // These are already encrypted with the same local installation key.
    // No password/private key is decrypted, exported, logged or returned.
    if(snapshot.automationSecrets)candidate.automationSecrets = {...vault.data.automationSecrets, [targetId]:snapshot.automationSecrets};
    if(snapshot.sitePasswordBindings)candidate.sitePasswordBindings={...vault.data.sitePasswordBindings,[targetId]:snapshot.sitePasswordBindings.map(entry=>({...entry,profileId:targetId}))};
    if(snapshot.walletIdentity)candidate.walletIdentities = {...vault.data.walletIdentities, [targetId]:snapshot.walletIdentity};
    candidate.events = [{id:crypto.randomUUID(), type:'profile-clone', profileId:targetId,
      text:'完整环境副本已创建；登录、扩展和钱包数据已复制，任务没有重复启动', at:createdAt}, ...(vault.data.events || [])].slice(0,120);
    vault.commit(candidate); committed = true;
    return {ok:true, id:targetId, sourceId, name:profile.name, files:files.length, bytes:totalBytes,
      fingerprintPreserved:true, copiedSavedCredentials:!!snapshot.automationSecrets, tasksCopied:false,
      originalDataModified:false, environmentStarted:false};
  } catch(error) {
    // Remove only a directory created and owned by this operation. Never clean
    // the source, existing environments, or arbitrary paths from input.
    if(owned && !committed) {
      targetInside(vault, owned, targetId);
      try {await realDirectory(path.dirname(owned)); await realDirectory(owned); await fsp.rm(owned, {recursive:true});}
      catch {throw fail('复制未完成，未登记新环境。未完成的副本已保留，原环境未修改，请稍后检查存储空间');}
    }
    if(error.code?.startsWith('PROFILE_COPY_') || error.code === 'INVALID_ARGUMENT')throw error;
    throw fail('完整复制未完成（'+(error.code || '保存失败')+'），原环境保留。请检查磁盘空间与文件占用后重试');
  }
}

function createProfileClone({vault, runtimes, get, occupied, close, exclusive, seal, unseal, isBusy = () => false,
  ensureStopped, onProgress = () => {}, changed = () => {}}) {
  const pending = new Set();
  return async ({id, name, closeSource = false}) => {
    checkId(id);
    if(typeof name !== 'string' || !name.trim() || name.trim().length > 80)throw fail('请填写 1–80 个字的副本名称', 'INVALID_ARGUMENT');
    if(pending.has(id) || isBusy(id))throw fail('此环境正在复制或保存，请等待完成', 'PROFILE_COPY_BUSY');
    pending.add(id); onProgress(id, {phase:'waiting', label:'正在准备完整复制'});
    try {return await runtimes.serialize(id, async () => {
      sourceMetadata(vault, id);
      if(isBusy(id))throw fail('此环境正在保存，请稍后再复制', 'PROFILE_COPY_BUSY');
      const record = get(id);
      if(record) {
        await record.ready;
        if(!closeSource)throw fail('请先正常关闭原环境，或选择“保存并关闭后复制”', 'PROFILE_COPY_RUNNING');
        if(await occupied(id, record))throw fail('原环境还有任务、下载或待确认请求。请先完成或释放，再完整复制', 'PROFILE_COPY_BUSY');
        onProgress(id, {phase:'closing', label:'正在保存并关闭原环境'});
        await close(id, {skipBackup:true});
      }
      if(get(id) || isBusy(id))throw fail('原环境尚未完成关闭，未复制数据', 'PROFILE_COPY_RUNNING');
      const result = await exclusive(id, () => cloneProfile({vault, sourceId:id, name, seal, unseal, ensureStopped,
        onProgress:progress => onProgress(id, progress)}));
      return {...result, savedAndClosed:!!record};
    });} finally {pending.delete(id);onProgress(id, null);changed();}
  };
}
module.exports = {cloneProfile, createProfileClone, assertProfileStopped};
