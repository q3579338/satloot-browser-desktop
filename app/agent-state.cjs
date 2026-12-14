const fs = require("node:fs"),
  path = require("node:path"),
  crypto = require("node:crypto");
const LEASE_MS = 120000;
const {createTaskQueue} = require('./task-queue.cjs');
function failure(code, message, details = {}) {
  const e = Error(message);
  e.code = code;
  e.details = details;
  return e;
}
function createAgentState({ folder, seal, unseal, profile }) {
  const file = folder && path.join(folder, ".ai-tasks.enc"),
    boot = crypto.randomUUID();
  let data = {
    version: 1,
    tasks: [],
    tabs: [],
    metrics: {
      calls: 0,
      retries: 0,
      failures: 0,
      screenshots: 0,
      humanInterventions: 0,
      stages: {},
    },
    events: [],
  };
  if (file && fs.existsSync(file)) {
    const saved = unseal(fs.readFileSync(file, "utf8"));
    if (saved.version !== 1)
      throw failure("STATE_VERSION", "任务记录版本无法读取，原记录已保留");
    data = saved;
    for (const t of data.tasks) {
      t.owner = null;
      t.leaseUntil = 0;
      if (!['released', 'completed', 'cancelled'].includes(t.status)) t.status = "suspended";
      t.waitingFor = null;
      t.humanPaused = !!t.humanPaused;
      t.pageIds = [...new Set([...(t.pageIds || []), t.pageId].filter(Boolean))];
    }
  }
  data.projectMetrics = Object.assign(
    Object.create(null),
    data.projectMetrics || {},
  );
  function persist() {
    if (!file) return;
    const tmp = file + ".next";
    fs.writeFileSync(tmp, seal(data), { mode: 0o600 });
    fs.renameSync(tmp, file);
    const index = path.join(folder, ".ai-index.json");
    fs.writeFileSync(
      index,
      JSON.stringify({
        version: 1,
        tasks: data.tasks.map((t) => ({
          id: t.id,
          name: t.name,
          projectId: t.projectId,
          pageId: t.pageId,
          pageIds: t.pageIds || [],
          ...queue.status(t),
          updatedAt: t.updatedAt,
        })),
      }),
      { mode: 0o600 },
    );
  }
  const queue = createTaskQueue({getTasks:()=>data.tasks, changed:persist});
  function alive(t) { return queue.holding(t); }
  function publicTask(t) {
    return {
      id: t.id,
      name: t.name,
      profileId: profile.id,
      projectId: t.projectId,
      pageId: t.pageId,
      pageIds: t.pageIds || [],
      createdPageIds:t.createdPageIds||[],
      primaryPageId:t.entryPageId||null,
      kind: t.kind || 'agent',
      ...queue.status(t),
      occupied: alive(t),
      leaseUntil: null,
      updatedAt: t.updatedAt,
      checkpoint: t.checkpoint
        ? {
            url: safeUrl(t.checkpoint.url),
            title: t.checkpoint.title,
            accountHint: t.checkpoint.accountHint || null,
            login: t.checkpoint.login,
          }
        : null,
      metrics: t.metrics || {},
    };
  }
  function list(project) {
    return data.tasks
      .filter((t) => !project || t.projectId === project)
      .map(publicTask);
  }
  function task(id, project) {
    const t = data.tasks.find((t) => t.id === id && t.projectId === project);
    if (!t) throw failure("TASK_NOT_FOUND", "没有找到本项目的可恢复任务");
    return t;
  }
  function claim(t, owner, pageId = t.pageId) {
    // Include a requested page before queue admission; otherwise a resumed task
    // could become active and only afterwards discover another page owner.
    queue.assertClaimable(t, owner);
    if (pageId) {
      if (alive(t)) assertPageAvailable(t, pageId);
      t.pageId = pageId;
      t.entryPageId ??= pageId;
      t.pageIds = [...new Set([...(t.pageIds || []), pageId])];
    }
    queue.claim(t, owner);
    t.boot = boot;
    persist();
    return t;
  }
  function start({ owner, projectId, pageId, name, loginCheck, kind='agent' }) {
    const live = data.tasks.filter(queue.pending);
    if (live.length >= 100)
      throw failure(
        "TASK_LIMIT",
        "当前环境已有 100 个运行或排队任务，请先释放不再使用的任务",
      );
    const t = {
      id: crypto.randomUUID(),
      name: String(name || "AI 任务").slice(0, 100),
      projectId,
      pageId,
      pageIds: pageId ? [pageId] : [],
      entryPageId:pageId,
      createdPageIds:[],
      kind,
      owner: null,
      status: "suspended",
      humanPaused: false,
      loginCheck: loginCheck || {},
      updatedAt: new Date().toISOString(),
      metrics: {
        calls: 0,
        retries: 0,
        failures: 0,
        screenshots: 0,
        humanInterventions: 0,
        stages: {},
      },
    };
    const history = data.tasks.filter(
      (x) =>
        !queue.pending(x) &&
        (x.status !== "released" ||
          Date.now() - Date.parse(x.updatedAt) < 86400000),
    );
    const historySlots = 99 - live.length;
    data.tasks = [
      ...live,
      ...(historySlots > 0 ? history.slice(-historySlots) : []),
    ];
    data.tasks.push(t);
    claim(t, owner);
    return t;
  }
  function requireOwner(t, owner) {
    return queue.requireCurrent(t, owner);
  }
  function pageOwner(pageId) {
    return queue.holders().find(t => (t.pageIds || []).includes(pageId) || t.pageId === pageId) || null;
  }
  function assertPageAvailable(t, pageId) {
    const holder = queue.holders().find(other => other !== t &&
      ((other.pageIds || []).includes(pageId) || other.pageId === pageId));
    if (holder) throw failure('TAB_BUSY', '另一个任务仍在使用此标签', {
      pageId, holderTaskId:holder.id, holderGroupId:holder.id, holderName:holder.name,
    });
  }
  function bindPage(t, owner, pageId) {
    queue.requireCurrent(t, owner);
    if (typeof pageId !== 'string' || !pageId) throw failure('INVALID_ARGUMENT', '标签编号不正确');
    assertPageAvailable(t, pageId);
    t.pageIds = [...new Set([...(t.pageIds || []), pageId])];
    queue.pagesChanged(t, owner); return t;
  }
  function bindObservedPage(t, owner, pageId) {
    // Internal page events may arrive after an already-dispatched click while
    // this group is paused. Recording its popup does not authorize any action.
    queue.requireObservedOwner(t, owner);
    if (typeof pageId !== 'string' || !pageId) throw failure('INVALID_ARGUMENT', '标签编号不正确');
    assertPageAvailable(t, pageId);
    t.pageIds = [...new Set([...(t.pageIds || []), pageId])];
    queue.pagesChanged(t, owner, {observed:true}); return t;
  }
  function unbindPage(t, owner, pageId) {
    queue.requireCurrent(t, owner);
    if (!(t.pageIds || []).includes(pageId)) throw failure('TAB_NOT_BOUND', '标签不属于当前任务');
    assertPageAvailable(t, pageId);
    // A close must never scrub another task's history, bindings or created tabs.
    t.pageIds = (t.pageIds || []).filter(id => id !== pageId);
    t.createdPageIds = (t.createdPageIds || []).filter(id => id !== pageId);
    if (t.entryPageId === pageId) t.entryPageId = null;
    if (t.pageId === pageId) t.pageId = t.entryPageId || t.pageIds[0] || null;
    t.updatedAt = new Date().toISOString();
    queue.pagesChanged(t, owner); return t;
  }
  function release(t, owner, finalStatus='released') {
    queue.finish(t, owner, finalStatus);
    return { ok: true, taskId: t.id, pagesPreserved: true };
  }
  function suspended(owner) { queue.suspendAll(owner); }
  function syncTabs(tabs) {
    data.tabs = tabs
      .map((t) => ({
        id: t.id,
        url: t.url,
        title: String(t.title || "").slice(0, 200),
      }))
      .slice(0, 100);
    persist();
  }
  function checkpoint(t, obs) {
    t.checkpoint = {
      pageId: obs.pageId || t.pageId,
      url: obs.url,
      title: obs.title,
      accountHint: obs.connection?.accountHint || null,
      login: obs.connection?.login || "unknown",
    };
    t.updatedAt = new Date().toISOString();
    persist();
  }
  function record(t, entry) {
    const projectId = entry.projectId || t?.projectId;
    if (projectId && !Object.hasOwn(data.projectMetrics, projectId))
      data.projectMetrics[projectId] = {
        calls: 0,
        retries: 0,
        failures: 0,
        screenshots: 0,
        humanInterventions: 0,
        stages: {},
      };
    for (const m of [
      data.metrics,
      t?.metrics,
      projectId ? data.projectMetrics[projectId] : null,
    ].filter(Boolean)) {
      m.calls++;
      m.retries += entry.retries || 0;
      if (!entry.ok) m.failures++;
      if (entry.screenshot) m.screenshots++;
      if (entry.intervention) m.humanInterventions++;
      for (const [k, v] of Object.entries(entry.stages || {}))
        m.stages[k] = (m.stages[k] || 0) + v;
    }
    data.events.push({
      at: new Date().toISOString(),
      taskId: t?.id || null,
      projectId: projectId || null,
      method: entry.method,
      code: entry.code || null,
      ok: entry.ok,
      durationMs: entry.durationMs,
      stages: entry.stages,
    });
    data.events = data.events.slice(-300);
    persist();
  }
  // Complete tasks and wallet confirmations never expire into another owner.
  function expire() {}
  return {
    data,
    persist,
    list,
    task,
    claim,
    start,
    requireOwner,
    release,
    suspended,
    syncTabs,
    checkpoint,
    record,
    expire,
    publicTask,
    alive,
    queue,
    pageOwner,
    bindPage,
    bindObservedPage,
    unbindPage,
    waiting:(t,owner,reason)=>queue.waiting(t,owner,reason),
  };
}
function safeUrl(value) {
  try {
    const u = new URL(value);
    if (u.protocol === "file:") return "satloot://newtab";
    u.username = "";
    u.password = "";
    for (const k of [...u.searchParams.keys()])
      if (
        /token|auth|pass|secret|key|code|session|credential|signature|ticket|nonce|challenge|(^|_)sid($|_)|^state$|^jwt$|^sso$/i.test(
          k,
        )
      )
        u.searchParams.set(k, "[hidden]");
    if (/(?:token|secret|password|ticket)=/i.test(u.hash)) u.hash = "[hidden]";
    return u.href;
  } catch {
    return "";
  }
}
function scrubText(value, secrets = {}) {
  let s = String(value ?? "");
  for (const v of Object.values(secrets))
    if (typeof v === "string" && v) s = s.split(v).join("[凭据已隐藏]");
  return s
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [已隐藏]")
    .replace(
      /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
      "[Token 已隐藏]",
    )
    .replace(/\b(?:0x)?[a-f\d]{64}\b/gi, "[敏感密钥已隐藏]")
    .replace(
      /((?:password|secret|api[_ -]?key|access[_ -]?token|refresh[_ -]?token|密码|私钥)\s*[:=]\s*)[^\s,;]+/gi,
      "$1[已隐藏]",
    );
}
function exportAgentState(folder, unseal) {
  const file = path.join(folder, ".ai-tasks.enc");
  return fs.existsSync(file) ? unseal(fs.readFileSync(file, "utf8")) : null;
}
function importAgentState(folder, value, seal) {
  if (!value) return;
  if (
    value.version !== 1 ||
    !Array.isArray(value.tasks) ||
    !Array.isArray(value.tabs) ||
    value.tasks.length > 100 ||
    value.tabs.length > 100 ||
    JSON.stringify(value).length > 1024 * 1024
  )
    throw Error("任务迁移记录不正确");
  const uuid = /^[a-f\d-]{36}$/i;
  const tabs = value.tabs
    .filter(
      (t) =>
        uuid.test(t.id) && typeof t.url === "string" && t.url.length < 12000,
    )
    .map((t) => ({
      id: t.id,
      url: safeUrl(t.url),
      title: String(t.title || "").slice(0, 200),
    }));
  const tasks = value.tasks
    .filter(
      (t) =>
        uuid.test(t.id) &&
        (t.pageId == null || uuid.test(t.pageId)) &&
        typeof t.projectId === "string",
    )
    .map((t) => ({
      id: t.id,
      pageId: t.pageId,
      pageIds: [...new Set([...(Array.isArray(t.pageIds)?t.pageIds:[]),t.pageId].filter(value=>typeof value==='string'&&uuid.test(value)))].slice(0,100),
      entryPageId:uuid.test(t.entryPageId||'')?t.entryPageId:t.pageId,
      createdPageIds:[],
      kind: t.kind==='recipe'?'recipe':'agent',
      projectId: t.projectId.slice(0, 100),
      name: String(t.name || "已迁入任务").slice(0, 100),
      owner: null,
      leaseUntil: 0,
      status: "suspended",
      humanPaused: false,
      waitingFor: null,
      updatedAt: new Date().toISOString(),
      loginCheck: Object.fromEntries(
        [
          "loggedInSelector",
          "loggedOutSelector",
          "accountSelector",
          "expectedAccount",
        ]
          .filter((k) => typeof t.loginCheck?.[k] === "string")
          .map((k) => [k, t.loginCheck[k].slice(0, 500)]),
      ),
      checkpoint: t.checkpoint
        ? {
            url: safeUrl(t.checkpoint.url),
            title: String(t.checkpoint.title || "").slice(0, 200),
            accountHint: String(t.checkpoint.accountHint || "").slice(0, 120),
            login: "unknown",
          }
        : null,
      metrics: {
        calls: 0,
        retries: 0,
        failures: 0,
        screenshots: 0,
        humanInterventions: 0,
        stages: {},
      },
    }));
  fs.writeFileSync(
    path.join(folder, ".ai-tasks.enc"),
    seal({
      version: 1,
      tabs,
      tasks,
      transfers: [],
      metrics: {
        calls: 0,
        retries: 0,
        failures: 0,
        screenshots: 0,
        humanInterventions: 0,
        stages: {},
      },
      events: [],
    }),
    { mode: 0o600 },
  );
}
module.exports = {
  createAgentState,
  failure,
  safeUrl,
  scrubText,
  LEASE_MS,
  exportAgentState,
  importAgentState,
};
