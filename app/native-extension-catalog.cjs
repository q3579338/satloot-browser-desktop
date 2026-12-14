'use strict';

// A read-only catalog of Chrome-owned packages. Never install a package, alter
// protected preferences, inspect extension storage, or start a browser here.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const CHROME_ID = /^[a-p]{32}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const VERSION = /^\d+(?:\.\d+){0,3}$/;
const VERSION_DIRECTORY = /^\d+(?:\.\d+){0,3}(?:_\d+)?$/;
// Exact store IDs, never a name/description heuristic. Sources:
// https://metamask.io/download/
// https://unisat.io/download (official Chrome-store link)
// vendor/binance-upstream.json (verified publisher key and CRX signature)
const OFFICIAL_PROVIDERS = Object.freeze({
  nkbihfbeogaeaoehlefnkodbefgpgknn: 'metamask',
  ppbibelpcjmhbdihakflkdcoccbgbkpo: 'unisat',
  cadiboklkpojfamcoggejbbdjcoiljjk: 'binance',
});
const WALLET_PAGES = {metamask: 'home.html', unisat: 'index.html', binance: 'index.html'};
const record = value => !!value && typeof value === 'object' && !Array.isArray(value);
const clean = (value, length) => typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, length) : '';
const canonical = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
function problem(code) { const error = new Error(code); error.catalogCode = code; return error; }
function sameStat(a, b) { return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs; }

function stableNativeId(profileId, chromeId) {
  if (!UUID.test(profileId || '') || !CHROME_ID.test(chromeId || '')) throw Error('环境或扩展编号不正确');
  const bytes = crypto.createHash('sha256').update('satloot.chrome-native.v1\0' + profileId.toLowerCase() + '\0' + chromeId).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 15) | 0x80; // RFC 9562 UUIDv8: namespaced SHA-256.
  bytes[8] = (bytes[8] & 63) | 0x80;
  const hex = bytes.toString('hex');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

// Check every path segment, including the trusted environment root, rather
// than only checking the final manifest. Junctions are symbolic links in Node.
function checkedPath(root, target, kind) {
  root = path.resolve(root); target = path.resolve(target);
  const relative = path.relative(root, target);
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw problem('unsafe-path');
  let current = root;
  const pieces = relative ? relative.split(path.sep) : [];
  for (let index = -1; index < pieces.length; index++) {
    if (index >= 0) current = path.join(current, pieces[index]);
    const stat = fs.lstatSync(current);
    if (stat.isSymbolicLink() || canonical(fs.realpathSync(current)) !== canonical(current)) throw problem('unsafe-path');
    const last = index === pieces.length - 1;
    if ((!last || kind === 'directory') && !stat.isDirectory()) throw problem('unsafe-path');
    if (last && kind === 'file' && (!stat.isFile() || stat.nlink > 1)) throw problem('unsafe-path');
    if (last) return stat;
  }
}

function readJson(root, target, limit) {
  const before = checkedPath(root, target, 'file');
  if (before.size > limit) throw problem('metadata-too-large');
  const fd = fs.openSync(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    if (!sameStat(before, fs.fstatSync(fd))) throw problem('metadata-changed');
    const raw = fs.readFileSync(fd, 'utf8');
    if (Buffer.byteLength(raw, 'utf8') > limit || !sameStat(before, fs.fstatSync(fd)) || !sameStat(before, checkedPath(root, target, 'file'))) throw problem('metadata-changed');
    const value = JSON.parse(raw);
    if (!record(value)) throw problem('invalid-metadata');
    return value;
  } finally { fs.closeSync(fd); }
}

function checkPackageTree(folder, directory) {
  const pending = [{directory, depth: 0}];
  let count = 0;
  while (pending.length) {
    const current = pending.pop();
    checkedPath(folder, current.directory, 'directory');
    if (current.depth > 64) throw problem('invalid-package-tree');
    for (const item of fs.readdirSync(current.directory, {withFileTypes: true})) {
      if (++count > 100000) throw problem('package-too-large');
      if (item.isSymbolicLink() || (!item.isFile() && !item.isDirectory())) throw problem('unsafe-path');
      if (item.isDirectory()) pending.push({directory: path.join(current.directory, item.name), depth: current.depth + 1});
    }
  }
}

function readSettings(folder, defaultRoot) {
  const settings = Object.create(null);
  for (const name of ['Preferences', 'Secure Preferences']) {
    let data;
    try { data = readJson(folder, path.join(defaultRoot, name), 32 * 1024 * 1024); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    const entries = data.extensions?.settings;
    if (entries !== undefined && !record(entries)) throw problem('invalid-metadata');
    for (const [id, entry] of Object.entries(entries || {})) if (CHROME_ID.test(id)) settings[id] = entry;
  }
  return settings;
}

function packageDirectory(defaultRoot, chromeId, entry) {
  if (!record(entry) || typeof entry.path !== 'string' || !entry.path || /[\u0000-\u001f\u007f]/.test(entry.path)) throw problem('invalid-package-path');
  const extensionsRoot = path.join(defaultRoot, 'Extensions');
  const raw = entry.path.replace(/\\/g, '/');
  let directory;
  if (path.isAbsolute(raw)) directory = path.resolve(raw);
  else {
    const segments = raw.split('/');
    if (segments[0] === 'Extensions') segments.shift();
    if (segments.length !== 2 || segments[0] !== chromeId || !VERSION_DIRECTORY.test(segments[1])) throw problem('invalid-package-path');
    directory = path.join(extensionsRoot, ...segments);
  }
  const pieces = path.relative(extensionsRoot, directory).split(path.sep);
  if (pieces.length !== 2 || pieces[0] !== chromeId || !VERSION_DIRECTORY.test(pieces[1])) throw problem('unsafe-path');
  if ((Number(entry.creation_flags || 0) & 32768) !== 0) throw problem('temporary-install');
  return {directory, versionDirectory: pieces[1]};
}

function localizedName(folder, directory, manifest) {
  const raw = clean(manifest.name, 240);
  const match = /^__MSG_([a-z0-9_@]+)__$/i.exec(raw);
  if (!match) return raw.slice(0, 120);
  const locale = manifest.default_locale;
  if (typeof locale !== 'string' || !/^[a-zA-Z]{2,3}(?:_[a-zA-Z0-9]{2,8}){0,2}$/.test(locale)) return '';
  try {
    const messages = readJson(folder, path.join(directory, '_locales', locale, 'messages.json'), 4 * 1024 * 1024);
    const key = Object.keys(messages).find(key => key.toLowerCase() === match[1].toLowerCase());
    return clean(messages[key]?.message, 120);
  } catch (error) {
    // A missing translation is a display fallback; an unsafe or changing path
    // means the package must not be published as available.
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return '';
    throw error;
  }
}

function localPage(folder, directory, value) {
  if (typeof value !== 'string' || !value || value.length > 1000 || /[\\\u0000-\u0020\u007f]/.test(value)) return '';
  const pathname = value.split(/[?#]/, 1)[0];
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch { return ''; }
  if (!decoded || /[\\:#?\u0000-\u001f\u007f]/.test(decoded) || decoded.startsWith('/') || decoded.split('/').some(part => !part || part === '.' || part === '..' || /[. ]$/.test(part))) return '';
  try { checkedPath(folder, path.join(directory, ...decoded.split('/')), 'file'); return value; }
  catch (error) { if (error.code === 'ENOENT') return ''; throw error; }
}

function enabledState(entry) {
  const reasons = entry.disable_reasons;
  if (Array.isArray(reasons) ? reasons.length > 0 : typeof reasons === 'number' && reasons !== 0) return {enabled: false, status: 'disabled'};
  if (reasons !== undefined && !Array.isArray(reasons) && (typeof reasons !== 'number' || !Number.isFinite(reasons))) return {enabled: false, status: 'unknown'};
  for (const key of ['blocklist_state', 'blacklist_state']) {
    if (entry[key] !== undefined && entry[key] !== 0) return {enabled: false, status: 'disabled'};
  }
  if (entry.state === 1) return {enabled: true, status: 'enabled'};
  return {enabled: false, status: entry.state === 0 || entry.state === 2 ? 'disabled' : 'unknown'};
}

function readPackage(folder, defaultRoot, profileId, chromeId, entry) {
  const {directory, versionDirectory} = packageDirectory(defaultRoot, chromeId, entry);
  checkPackageTree(folder, directory);
  const manifest = readJson(folder, path.join(directory, 'manifest.json'), 2 * 1024 * 1024);
  if (typeof manifest.name !== 'string' || !manifest.name.trim() || !VERSION.test(manifest.version || '') || ![2, 3].includes(manifest.manifest_version) || versionDirectory.split('_')[0] !== manifest.version) throw problem('invalid-manifest');
  if (manifest.key !== undefined) {
    if (typeof manifest.key !== 'string') throw problem('manifest-identity-mismatch');
    const id = crypto.createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex').slice(0, 32).replace(/[0-9a-f]/g, digit => String.fromCharCode(97 + parseInt(digit, 16)));
    if (id !== chromeId) throw problem('manifest-identity-mismatch');
  }
  const provider = OFFICIAL_PROVIDERS[chromeId] || 'custom';
  const candidates = [WALLET_PAGES[provider], manifest.options_ui?.page, manifest.options_page, manifest.action?.default_popup, manifest.browser_action?.default_popup, manifest.page_action?.default_popup];
  let page = '';
  for (const candidate of candidates) { page = localPage(folder, directory, candidate); if (page) break; }
  return {
    id: stableNativeId(profileId, chromeId), chromeId,
    name: localizedName(folder, directory, manifest) || '扩展 ' + chromeId.slice(0, 8),
    version: manifest.version, entry: page, provider,
    ...enabledState(entry), available: true, registered: true, reason: '',
    storage: 'chrome-native', readOnly: true,
    nativePath: path.relative(path.join(folder, 'browser', 'chromium'), directory).split(path.sep).join('/'),
  };
}

function unavailable(existing, profileId, reason) {
  return {
    id: stableNativeId(profileId, existing.chromeId), chromeId: existing.chromeId,
    name: clean(existing.name, 120) || '扩展 ' + existing.chromeId.slice(0, 8),
    version: clean(existing.version, 50), entry: '',
    provider: OFFICIAL_PROVIDERS[existing.chromeId] || 'custom',
    enabled: false, available: false, registered: false, status: 'unavailable', reason,
    storage: 'chrome-native', readOnly: true, nativePath: '',
  };
}

function compareVersionDirectories(left, right) {
  const parts = value => {
    const [version, revision = '0'] = value.split('_');
    const numbers = version.split('.').map(value => BigInt(value));
    while (numbers.length < 4) numbers.push(0n);
    return [...numbers, BigInt(revision)];
  };
  const a = parts(left), b = parts(right);
  for (let index = 0; index < a.length; index++) if (a[index] !== b[index]) return a[index] > b[index] ? -1 : 1;
  return right.localeCompare(left);
}

function packageFolders(folder, defaultRoot) {
  const directory = path.join(defaultRoot, 'Extensions');
  try { checkedPath(folder, directory, 'directory'); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  return fs.readdirSync(directory, {withFileTypes: true}).filter(item => CHROME_ID.test(item.name)).map(item => item.name);
}

function fallbackPackage(folder, defaultRoot, profileId, chromeId, report) {
  const directory = path.join(defaultRoot, 'Extensions', chromeId);
  checkedPath(folder, directory, 'directory');
  const versions = fs.readdirSync(directory, {withFileTypes: true}).map(item => item.name).filter(name => VERSION_DIRECTORY.test(name)).sort(compareVersionDirectories);
  for (const version of versions) {
    try {
      const extension = readPackage(folder, defaultRoot, profileId, chromeId, {path: chromeId + '/' + version});
      // Files surviving an import do not prove Chrome has registered or enabled
      // them. Only Chrome's own extension page may confirm/change that state.
      return {...extension, registered: false, enabled: false, status: 'unknown', reason: 'registration-unconfirmed'};
    } catch (error) { report(chromeId, error); }
  }
  return null;
}

// The caller owns persistence. Keep this result out of managed extension
// installers/toggles: Chrome owns these packages and their enabled state.
function refreshNativeExtensions({folder, profileId, extensions = []} = {}) {
  if (typeof folder !== 'string' || !path.isAbsolute(folder) || !UUID.test(profileId || '') || !Array.isArray(extensions)) throw Error('原生扩展目录参数不正确');
  const managed = extensions.filter(item => record(item) && item.storage !== 'chrome-native').map(item => ({...item}));
  const managedIds = new Set(managed.map(item => item.chromeId));
  const managedProviders = new Set(managed.map(item => item.provider).filter(value => Object.values(OFFICIAL_PROVIDERS).includes(value)));
  const shadowed = id => managedIds.has(id) || managedProviders.has(OFFICIAL_PROVIDERS[id]);
  const previous = new Map();
  for (const item of extensions) if (record(item) && item.storage === 'chrome-native' && CHROME_ID.test(item.chromeId || '') && !shadowed(item.chromeId)) previous.set(item.chromeId, item);
  const native = new Map(), failures = new Map();
  const warnings = [], warningKeys = new Set();
  let complete = true, settings, ids = [];
  const defaultRoot = path.join(folder, 'browser', 'chromium', 'Default');
  const report = (chromeId, error) => {
    const code = error.catalogCode || (error.code === 'ENOENT' ? 'package-missing' : 'package-unavailable');
    const key = (chromeId || '') + ':' + code;
    complete = false;
    if (!warningKeys.has(key)) { warningKeys.add(key); warnings.push(chromeId ? {chromeId, code} : {code}); }
    return code;
  };
  try { settings = readSettings(folder, defaultRoot); }
  catch (error) {
    report(null, problem('preferences-unavailable'));
  }
  try { ids = packageFolders(folder, defaultRoot); }
  catch (error) { report(null, error); }
  const diskIds = new Set(ids);
  if (settings) {
    for (const [chromeId, entry] of Object.entries(settings)) {
      if (shadowed(chromeId)) continue;
      // Component extensions and retained metadata without a package are not
      // part of this catalog. Missing registration fields are common after an
      // import and are handled by the directory fallback below.
      if (!diskIds.has(chromeId)) {
        if (previous.has(chromeId)) failures.set(chromeId, 'package-missing');
        continue;
      }
      if (!record(entry) || !entry.path) continue;
      try { native.set(chromeId, readPackage(folder, defaultRoot, profileId, chromeId, entry)); }
      catch (error) {
        failures.set(chromeId, report(chromeId, error));
      }
    }
  }
  for (const chromeId of ids) {
    if (native.has(chromeId) || shadowed(chromeId)) continue;
    try {
      const extension = fallbackPackage(folder, defaultRoot, profileId, chromeId, report);
      if (extension) native.set(chromeId, extension);
      else failures.set(chromeId, 'package-unavailable');
    } catch (error) { failures.set(chromeId, report(chromeId, error)); }
  }
  for (const [id, item] of previous) if (!native.has(id)) {
    const reason = failures.get(id) || (settings ? 'package-missing' : 'preferences-unavailable');
    native.set(id, unavailable(item, profileId, reason));
  }
  const nativeExtensions = [...native.values()];
  return {extensions: [...managed, ...nativeExtensions], nativeExtensions, complete, warnings};
}

module.exports = {refreshNativeExtensions, stableNativeId, OFFICIAL_PROVIDERS};
