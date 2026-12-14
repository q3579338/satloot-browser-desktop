const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const fsp = fs.promises;
const NAME = /^([a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12})-(\d{13,16})$/i;
function statOrNull(p) { try { return fs.lstatSync(p); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } }

// The archive directory is the only deletion root. Never accept a caller path,
// follow a junction, or expose sealed profile metadata to the renderer.
function directory(vault, name) {
  if (!NAME.test(name || '')) throw Error('归档编号不正确，请刷新列表');
  const root = path.resolve(vault.root), base = path.join(root, 'archived');
  for (const p of [root, base]) {
    const stat = statOrNull(p);
    if (stat && (stat.isSymbolicLink() || !stat.isDirectory()))
      throw Error('归档目录是链接或类型异常，已停止操作');
  }
  const target = path.resolve(base, name);
  if (path.dirname(target) !== base) throw Error('归档路径超出范围');
  const stat = statOrNull(target);
  if (stat && (stat.isSymbolicLink() || !stat.isDirectory()))
    throw Error('归档含有目录链接，已停止操作');
  return target;
}

function listArchives(vault) {
  const records = new Map((vault.data.archives || []).filter(a => NAME.test(a.directory)).map(a => [a.directory, a]));
  const base = path.join(vault.root, 'archived');
  if (fs.existsSync(base)) {
    if (fs.lstatSync(base).isSymbolicLink()) throw Error('归档目录是链接，已停止读取');
    for (const entry of fs.readdirSync(base, {withFileTypes: true})) {
      if (NAME.test(entry.name) && !records.has(entry.name)) records.set(entry.name, {directory: entry.name});
    }
  }
  return [...records.values()].map(a => {
    const match = a.directory.match(NAME), profileId = match[1];
    let problem = '', exists = false;
    try { exists = fs.existsSync(directory(vault, a.directory)); } catch (e) { problem = e.message; }
    const active = vault.data.profiles.some(p => p.id === profileId);
    return {id: a.directory, profileId, name: a.profile?.name || '旧版归档 · ' + profileId.slice(0, 8),
      archivedAt: a.archivedAt || new Date(Math.min(Number(match[2]), 8640000000000000)).toISOString(),
      canRestore: a.profile?.id === profileId && !a.deletePending && !problem && !active,
      hasMetadata: !!a.profile, deletePending: !!a.deletePending, dataPresent: exists,
      problem: problem || (active ? '同编号环境已在环境库中，不能覆盖' : ''),
      path: path.join(base, a.directory)};
  }).sort((a, b) => b.archivedAt.localeCompare(a.archivedAt));
}

async function inventory(target) {
  const hash = crypto.createHash('sha256'); let bytes = 0, files = 0, entries = 0;
  async function walk(p) {
    const stat = await fsp.lstat(p);
    if (stat.isSymbolicLink()) throw Error('归档中含有链接，已停止操作');
    if (++entries > 250000) throw Error('归档文件过多，请分开处理');
    hash.update(JSON.stringify([path.relative(target, p), stat.dev, stat.ino, stat.size, stat.mtimeMs]));
    if (stat.isDirectory()) {
      for (const name of (await fsp.readdir(p)).sort()) await walk(path.join(p, name));
    } else if (stat.isFile()) { bytes += stat.size; files++; }
    else throw Error('归档文件类型异常，已停止操作');
  }
  if (fs.existsSync(target)) await walk(target);
  return {bytes, files, signature: hash.digest('hex')};
}

function createArchiveLibrary({vault, isBusy = () => false, changed = () => {}, now = Date.now}) {
  const previews = new Map(); let queue = Promise.resolve();
  const serial = fn => { const next = queue.then(fn, fn); queue = next.catch(() => {}); return next; };
  const lookup = id => {
    directory(vault, id);
    const entry = listArchives(vault).find(a => a.id === id);
    if (!entry) throw Error('归档已变化，请刷新列表');
    if (entry.problem) throw Error(entry.problem);
    if (vault.data.profiles.some(p => p.id === entry.profileId) || isBusy(entry.profileId)) throw Error('环境仍在使用，不能操作这份归档');
    return entry;
  };
  const metadata = id => JSON.stringify((vault.data.archives || []).find(a => a.directory === id) || null);
  async function restore(id) {
    const entry = lookup(id);
    if (!entry.canRestore) throw Error(entry.deletePending ? '这份归档曾开始删除，不能恢复；可继续清理' : '旧版归档缺少环境配置，不能自动恢复。文件仍可在目录中查看');
    const from = directory(vault, id), target = vault.folder(entry.profileId), parent = path.dirname(target);
    if (fs.existsSync(parent) && fs.lstatSync(parent).isSymbolicLink()) throw Error('环境目录是链接，已停止恢复');
    if (fs.existsSync(target)) throw Error('原位置已有数据，不能覆盖；请先检查环境库');
    await inventory(from);
    const record = vault.data.archives.find(a => a.directory === id);
    const previous = {profiles: vault.data.profiles, archives: vault.data.archives}; let moved = false;
    try {
      fs.mkdirSync(parent, {recursive: true});
      if (fs.existsSync(from)) { fs.renameSync(from, target); moved = true; }
      vault.data.profiles = [...previous.profiles, structuredClone(record.profile)];
      vault.data.archives = previous.archives.filter(a => a.directory !== id);
      vault.persist();
    } catch (error) {
      Object.assign(vault.data, previous);
      if (moved) fs.renameSync(target, from);
      throw error;
    }
    changed(); return {ok: true, id: entry.profileId, name: entry.name, restored: true};
  }
  async function prepare(ids) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 1000 || new Set(ids).size !== ids.length) throw Error('请选择有效的归档');
    const items = [];
    for (const id of ids) {
      const entry = lookup(id), stat = await inventory(directory(vault, id));
      items.push({id, name: entry.name, ...stat, metadata: metadata(id)});
    }
    for (const [token, p] of previews) if (p.expiresAt < now()) previews.delete(token);
    const token = crypto.randomBytes(24).toString('hex'), expiresAt = now() + 180000;
    previews.set(token, {items, expiresAt});
    return {token, expiresAt, items: items.map(({id, name, files, bytes}) => ({id, name, files, bytes})),
      bytes: items.reduce((n, a) => n + a.bytes, 0), count: items.length};
  }
  async function remove(token) {
    const preview = previews.get(token); previews.delete(token);
    if (!preview || preview.expiresAt < now()) throw Error('删除确认已过期，请重新选择');
    const deleted = [], failed = [];
    for (const item of preview.items) {
      try {
        const entry = lookup(item.id), target = directory(vault, item.id);
        if (metadata(item.id) !== item.metadata || (await inventory(target)).signature !== item.signature)
          throw Error('归档内容已变化，请重新确认');
        const oldArchives = vault.data.archives;
        // Persist an incomplete-deletion marker first. A crash or access error
        // must never leave a partly erased wallet presented as restorable.
        const stored = (oldArchives || []).find(a => a.directory === item.id);
        vault.data.archives = [...(oldArchives || []).filter(a => a.directory !== item.id),
          {...stored, directory: item.id, archivedAt: entry.archivedAt, deletePending: true}];
        try { vault.persist(); } catch (e) { vault.data.archives = oldArchives; throw e; }
        directory(vault, item.id); // Revalidate resolved root immediately before deletion.
        await fsp.rm(target, {recursive: true, force: true, maxRetries: 0});
        const pending = {archives: vault.data.archives, recipes: vault.data.recipes, automationSecrets: vault.data.automationSecrets, walletIdentities: vault.data.walletIdentities};
        vault.data.archives = vault.data.archives.filter(a => a.directory !== item.id);
        if (!vault.data.archives.some(a => a.profile?.id === entry.profileId) && !vault.data.profiles.some(p => p.id === entry.profileId)) {
          for (const key of ['recipes', 'automationSecrets', 'walletIdentities']) if (vault.data[key]) {
            vault.data[key] = {...vault.data[key]}; delete vault.data[key][entry.profileId];
          }
        }
        try { vault.persist(); } catch (e) { Object.assign(vault.data, pending); throw Error('文件已删除，但清理记录未保存。请刷新后继续清理'); }
        deleted.push({id: item.id, name: item.name});
      } catch (e) { failed.push({id: item.id, name: item.name, error: e.message}); }
    }
    changed(); return {ok: failed.length === 0, deleted, failed, remaining: listArchives(vault).length};
  }
  return {list: () => listArchives(vault), folder: id => id ? directory(vault, lookup(id).id) : path.dirname(directory(vault, '00000000-0000-0000-0000-000000000000-0000000000000')),
    restore: id => serial(() => restore(id)), prepare: ids => serial(() => prepare(ids)), remove: token => serial(() => remove(token))};
}
module.exports = {createArchiveLibrary, listArchives, inventory};
