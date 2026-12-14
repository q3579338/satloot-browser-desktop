'use strict';

// Owner API client. Authentication stays in the main process; no browser session
// is imported and no execution, pairing or approval endpoint is exposed here.
const MAX_RESPONSE = 8 * 1024 * 1024;
const MAX_REQUEST = 262144;
const COOKIE_NAME = 'satloot_workspace';
const LISTS = ['projects', 'tasks', 'updates', 'milestones', 'resources', 'sources', 'attachments', 'devices', 'runs', 'requests'];
const MUTATIONS = Object.freeze({
  projects: '/api/projects', tasks: '/api/tasks', updates: '/api/updates',
  milestones: '/api/milestones', resources: '/api/resources', sources: '/api/sources',
  'candidates.promote': '/api/candidates/promote',
});
const RESULT_LISTS = {project: 'projects', task: 'tasks', update: 'updates', milestone: 'milestones', resource: 'resources', source: 'sources'};

class WorkspaceError extends Error {
  constructor(message, status = 0, code = 'WORKSPACE_ERROR') {
    super(message); this.name = 'WorkspaceError'; this.status = status; this.code = code;
  }
}

function endpoint(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\\\r\n\t]/.test(value)) throw new WorkspaceError('工作台地址不正确', 400);
  let url;
  try { url = new URL(value.trim()); } catch { throw new WorkspaceError('请输入完整的工作台网址', 400); }
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))) {
    throw new WorkspaceError('远程工作台需要 HTTPS；本机可用 http://127.0.0.1:端口，账号密码请单独填写', 400);
  }
  if (/%(?:2f|5c|00|0a|0d)/i.test(url.pathname)) throw new WorkspaceError('工作台路径不正确', 400);
  return url.href.replace(/\/+$/, '');
}

function secretValues(connection) {
  return [connection?.cookie, connection?.cookie?.slice(COOKIE_NAME.length + 1), connection?.csrf].filter(value => typeof value === 'string' && value.length >= 16);
}
function redact(value, secrets) {
  let text = value;
  for (const secret of secrets) if (secret) text = text.split(secret).join('[已隐藏]');
  return text;
}
function clean(value, depth = 0, secrets = []) {
  if (depth > 40) throw new WorkspaceError('工作台数据层级过多', 502);
  if (Array.isArray(value)) return value.map(item => clean(item, depth + 1, secrets));
  if (value && typeof value === 'object') {
    const result = {};
    for (const [key, item] of Object.entries(value)) {
      if (/password|passwd|secret|cookie|csrf|token|authorization|session|claimHash|idempotencyKey|^__proto__$|^constructor$|^prototype$/i.test(key)) continue;
      result[key] = clean(item, depth + 1, secrets);
    }
    return result;
  }
  return typeof value === 'string' ? redact(value, secrets) : value;
}

function emptySnapshot() { return Object.fromEntries([...LISTS, 'candidates'].map(key => [key, []])); }
function snapshotOf(state, catalog, secrets = []) {
  if (!state || typeof state !== 'object' || Array.isArray(state) || !catalog || !Array.isArray(catalog.rows)) throw new WorkspaceError('工作台返回的数据格式不正确', 502);
  const snapshot = emptySnapshot();
  for (const key of LISTS) {
    if (!Array.isArray(state[key])) throw new WorkspaceError('工作台返回的数据不完整，请稍后同步', 502);
    snapshot[key] = clean(state[key], 0, secrets);
  }
  for (const key of ['version', 'serverTime', 'importInfo']) if (Object.hasOwn(state, key)) snapshot[key] = clean(state[key], 0, secrets);
  snapshot.candidates = clean(catalog.rows, 0, secrets);
  return snapshot;
}

async function readJson(response) {
  const type = response.headers?.get('content-type') || '';
  if (!/^application\/json(?:\s*;|$)/i.test(type)) throw new WorkspaceError('工作台接口没有返回 JSON，请确认地址是项目工作台', 502);
  const declared = Number(response.headers.get('content-length'));
  if (declared > MAX_RESPONSE) throw new WorkspaceError('工作台返回的数据过大', 502);
  const chunks = []; let size = 0;
  if (!response.body) throw new WorkspaceError('工作台接口返回为空', 502);
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > MAX_RESPONSE) throw new WorkspaceError('工作台返回的数据过大', 502);
    chunks.push(Buffer.from(chunk));
  }
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new WorkspaceError('工作台返回的数据无法读取', 502); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new WorkspaceError('工作台返回的数据格式不正确', 502);
  return body;
}

function sessionCookie(headers) {
  const values = typeof headers?.getSetCookie === 'function' ? headers.getSetCookie() : [headers?.get('set-cookie') || ''];
  for (const value of values) {
    const match = value.match(/(?:^|,\s*)satloot_workspace=([A-Za-z0-9_-]{16,1024})(?:;|$)/);
    if (match) return COOKIE_NAME + '=' + match[1];
  }
  throw new WorkspaceError('工作台没有返回有效的登录会话，请确认地址', 502);
}

function csrfToken(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{16,1024}$/.test(value)) throw new WorkspaceError('工作台没有返回有效的登录校验', 502);
  return value;
}

class WorkspaceClient {
  constructor({vault, seal = vault?.seal, unseal = vault?.unseal, fetchImpl = globalThis.fetch, timeoutMs = 15000, now = () => new Date().toISOString()} = {}) {
    if (!vault?.data || typeof vault.persist !== 'function' || typeof seal !== 'function' || typeof unseal !== 'function' || typeof fetchImpl !== 'function') throw new TypeError('WorkspaceClient needs vault, encryption and fetch');
    this.vault = vault; this.seal = seal; this.unseal = unseal; this.fetchImpl = fetchImpl;
    this.timeoutMs = Math.min(60000, Math.max(100, timeoutMs)); this.now = now;
    this.connection = null; this.cache = null; this.online = false; this.error = ''; this.tail = Promise.resolve();
    try {
      if (vault.data.workspaceConnection) {
        const saved = unseal(vault.data.workspaceConnection);
        if (saved.version !== 1 || endpoint(saved.url) !== saved.url || typeof saved.username !== 'string') throw Error('Invalid connection');
        if (saved.cookie && !/^satloot_workspace=[A-Za-z0-9_-]{16,1024}$/.test(saved.cookie)) throw Error('Invalid session');
        if (saved.cookie) csrfToken(saved.csrf);
        this.connection = saved;
      }
      if (vault.data.workspaceCache) {
        const saved = unseal(vault.data.workspaceCache);
        if (saved.version === 1 && this._sameSource(saved, this.connection)) {
          const {candidates, ...state} = saved.snapshot || {};
          this.cache = {...saved, snapshot: snapshotOf(state, {rows: candidates}, secretValues(this.connection))};
        }
      }
    } catch { this.error = '本机工作台记录无法读取，请重新连接；原记录保留'; }
  }

  _sameSource(a, b) { return !!a && !!b && a.url === b.url && a.username === b.username; }
  _queue(fn) { const next = this.tail.catch(() => {}).then(fn); this.tail = next.catch(() => {}); return next; }
  _save() {
    // Seal both fields before changing the vault; never serialize the password.
    const connection = this.connection ? this.seal(this.connection) : null;
    const cache = this.cache ? this.seal(this.cache) : null;
    const previousConnection = this.vault.data.workspaceConnection, previousCache = this.vault.data.workspaceCache;
    this.vault.data.workspaceConnection = connection; this.vault.data.workspaceCache = cache;
    try { this.vault.persist(); }
    catch {
      if (previousConnection === undefined) delete this.vault.data.workspaceConnection; else this.vault.data.workspaceConnection = previousConnection;
      if (previousCache === undefined) delete this.vault.data.workspaceCache; else this.vault.data.workspaceCache = previousCache;
      throw new WorkspaceError('本机工作台记录未能保存，请检查数据目录', 507, 'WORKSPACE_STORAGE');
    }
  }

  status() {
    const c = this.connection, cache = this._sameSource(this.cache, c) ? this.cache : null;
    return {url: c?.url || '', username: c?.username || '', configured: !!c, authenticated: !!c?.cookie,
      online: this.online, lastSyncedAt: cache?.lastSyncedAt || null, error: this.error,
      stale: !this.online || !!this.error || !cache || Date.parse(this.now()) - Date.parse(cache.lastSyncedAt) > 60000};
  }
  cached() {
    return {connection: this.status(), snapshot: structuredClone(this._sameSource(this.cache, this.connection) ? this.cache.snapshot : emptySnapshot())};
  }

  async _fetch(connection, route, {body, login = false} = {}) {
    // route is produced exclusively from fixed strings above, never a renderer URL.
    const url = connection.url + route, origin = new URL(connection.url).origin;
    if (new URL(url).origin !== origin || !route.startsWith('/api/')) throw new WorkspaceError('工作台接口来源不正确', 400);
    const headers = {'Accept': 'application/json', 'Origin': origin};
    if (!login) {
      if (!connection.cookie) throw new WorkspaceError('请先登录工作台', 401, 'WORKSPACE_AUTH');
      headers.Cookie = connection.cookie;
    }
    let serialized;
    if (body !== undefined) {
      try { serialized = JSON.stringify(body); } catch { throw new WorkspaceError('保存内容格式不正确', 400); }
      if (Buffer.byteLength(serialized || '') > MAX_REQUEST) throw new WorkspaceError('内容过大，请分批保存', 413);
      headers['Content-Type'] = 'application/json';
      if (!login) headers['X-Workspace-CSRF'] = csrfToken(connection.csrf);
    }
    let response;
    try {
      response = await this.fetchImpl(url, {method: body === undefined ? 'GET' : 'POST', headers, body: serialized,
        redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(this.timeoutMs)});
    } catch (error) {
      throw new WorkspaceError(error?.name === 'TimeoutError' || error?.name === 'AbortError' ? '连接工作台超时，最近同步的数据仍可查看' : '无法连接工作台，最近同步的数据仍可查看', 0, 'WORKSPACE_NETWORK');
    }
    if (response.redirected || (response.status >= 300 && response.status < 400) || (response.url && response.url !== url)) throw new WorkspaceError('工作台接口发生跳转，已停止连接，请填写最终工作台地址', 502, 'WORKSPACE_REDIRECT');
    const data = await readJson(response);
    if (!response.ok) {
      const unsafe = typeof data.error === 'string' && data.error.length < 2000 ? data.error : '工作台请求失败（' + response.status + '）';
      const message = redact(unsafe, [...secretValues(connection), ...(login && typeof body?.password === 'string' ? [body.password] : [])]);
      throw new WorkspaceError(message, response.status, response.status === 409 ? 'WORKSPACE_CONFLICT' : response.status === 401 ? 'WORKSPACE_AUTH' : 'WORKSPACE_HTTP');
    }
    return {data, response};
  }

  _failed(error) {
    this.online = false; this.error = error instanceof WorkspaceError ? error.message : '同步未完成，最近同步的数据仍可查看';
    if (error.status === 401 && this.connection) {
      this.connection = {...this.connection, cookie: '', csrf: ''};
      try { this._save(); } catch { /* Preserve the authentication error; never replay a request. */ }
    }
  }

  async _sync() {
    if (!this.connection) throw new WorkspaceError('请先连接项目工作台', 401, 'WORKSPACE_AUTH');
    const c = this.connection;
    try {
      const session = (await this._fetch(c, '/api/session')).data;
      if (session.authenticated !== true) throw new WorkspaceError('工作台登录已过期，请重新登录；本机缓存仍可查看', 401, 'WORKSPACE_AUTH');
      if (session.username !== c.username) throw new WorkspaceError('工作台账号发生变化，请重新连接', 401, 'WORKSPACE_AUTH');
      c.csrf = csrfToken(session.csrf);
      const [state, catalog] = await Promise.all([this._fetch(c, '/api/state'), this._fetch(c, '/api/catalog')]);
      const next = {version: 1, url: c.url, username: c.username, lastSyncedAt: this.now(), snapshot: snapshotOf(state.data, catalog.data, secretValues(c))};
      const old = this.cache; this.cache = next;
      try { this._save(); } catch (error) { this.cache = old; throw error; }
      this.online = true; this.error = '';
      return this.cached();
    } catch (error) { this._failed(error); throw error; }
  }

  connect({url, username, password} = {}) {
    return this._queue(async () => {
      const base = endpoint(url);
      if (typeof username !== 'string' || !username.trim() || username.length > 200 || typeof password !== 'string' || !password || password.length > 256) throw new WorkspaceError('请填写工作台账号和密码', 400);
      const candidate = {version: 1, url: base, username: username.trim()};
      // A successful login to a new source/account replaces its old cache only
      // after credentials are checked. A failed login leaves the previous source intact.
      const {data, response} = await this._fetch(candidate, '/api/login', {body: {username: candidate.username, password}, login: true});
      if (data.authenticated !== true || data.username !== candidate.username) throw new WorkspaceError('工作台登录响应不正确', 502);
      candidate.cookie = sessionCookie(response.headers); candidate.csrf = csrfToken(data.csrf); candidate.connectedAt = this.now();
      const oldConnection = this.connection, oldCache = this.cache;
      this.connection = candidate;
      if (!this._sameSource(oldCache, candidate)) this.cache = null;
      try { this._save(); } catch (error) { this.connection = oldConnection; this.cache = oldCache; throw error; }
      this.online = false; this.error = '';
      try { return await this._sync(); } catch { return this.cached(); }
    });
  }

  sync() { return this._queue(() => this._sync()); }

  disconnect() {
    return this._queue(async () => {
      const previous = this.connection;
      // Removing the local session does not touch website projects or any profile.
      // The one logout attempt is best effort; there is no retry queue.
      if (previous?.cookie) { try { await this._fetch(previous, '/api/logout', {body: {}}); } catch {} }
      this.connection = null; this.cache = null; this.online = false; this.error = '';
      this._save(); return this.cached();
    });
  }

  request(action, input = {}) {
    return this._queue(async () => {
      const route = Object.hasOwn(MUTATIONS, action) ? MUTATIONS[action] : null;
      if (!route) throw new WorkspaceError('此工作台操作尚未开放', 400, 'WORKSPACE_ACTION');
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new WorkspaceError('保存内容格式不正确', 400);
      if (!this.connection?.cookie) throw new WorkspaceError('请先登录工作台', 401, 'WORKSPACE_AUTH');
      let result;
      try { result = clean((await this._fetch(this.connection, route, {body: input})).data, 0, secretValues(this.connection)); }
      catch (error) {
        this._failed(error);
        // Timeouts / unavailable responses can happen after the server committed.
        // Never replay a POST and never claim that such a save definitely failed.
        if (!error.status || error.status >= 500) {
          const uncertain = new WorkspaceError('保存结果尚未确认，请先同步查看记录，避免重复提交。' + error.message, error.status, 'WORKSPACE_UNCONFIRMED');
          uncertain.mayHaveApplied = true; throw uncertain;
        }
        throw error;
      }
      if (this.cache && this._sameSource(this.cache, this.connection)) {
        for (const [key, list] of Object.entries(RESULT_LISTS)) if (result[key]?.id) {
          const rows = this.cache.snapshot[list], index = rows.findIndex(row => row.id === result[key].id);
          if (index < 0) rows.push(result[key]); else rows[index] = result[key];
        }
        if (action === 'candidates.promote' && result.project?.id) {
          const candidate = this.cache.snapshot.candidates.find(row => row.id === input.id);
          if (candidate) candidate.promotedProjectId = result.project.id;
        }
        try { this._save(); } catch (error) { this._failed(error); }
      }
      // A refresh failure is reported in connection.error, while the confirmed
      // result remains successful so the UI does not submit the same change twice.
      try { await this._sync(); }
      catch (error) { this.error = '已保存，刷新未完成：' + error.message; }
      return {result: structuredClone(result), ...this.cached()};
    });
  }
}

module.exports = {WorkspaceClient, WorkspaceError, endpoint};
