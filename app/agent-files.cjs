const fs = require("node:fs"),
  path = require("node:path"),
  crypto = require("node:crypto");
const { failure, safeUrl } = require("./agent-state.cjs");
function createAgentFiles({ folder, context, view, state, onFileChooser=()=>{}, onChooserChanged=()=>{} }) {
  const inbox = path.join(folder, "Transfers", "Inbox"),
    outbox = path.join(folder, "Downloads");
  fs.mkdirSync(inbox, { recursive: true });
  fs.mkdirSync(outbox, { recursive: true });
  state.data.transfers ??= [];
  const pending = new Map(),
    bound = new WeakSet(),
    jobs = new Map();
  let downloadSession;
  function rows(t) {
    return state.data.transfers
      .filter((x) => x.pageId === t.pageId)
      .map((x) => ({ ...x, url: x.url ? safeUrl(x.url) : undefined }));
  }
  function add(record) {
    state.data.transfers.push(record);
    state.data.transfers = state.data.transfers.slice(-60);
    state.persist();
    return record;
  }
  function filePaths(files) {
    if (!Array.isArray(files) || !files.length || files.length > 10)
      throw failure("INVALID_ARGUMENT", "每次上传需要 1–10 个已允许的文件");
    let total = 0;
    return files.map((name) => {
      if (typeof name !== "string" || name.length > 500)
        throw failure("INVALID_ARGUMENT", "文件名无效");
      const candidate = path.resolve(inbox, name),
        relative = path.relative(inbox, candidate);
      if (relative.startsWith("..") || path.isAbsolute(relative))
        throw failure(
          "LOCAL_FILE_APPROVAL_REQUIRED",
          "此文件不在当前环境的上传区",
          {
            nextStep:
              "把需要上传的文件放入此环境 Transfers/Inbox，再使用文件名上传",
            inbox,
          },
        );
      let real;
      try {
        real = fs.realpathSync(candidate);
      } catch {
        throw failure("FILE_NOT_FOUND", "上传文件不存在", { inbox });
      }
      const rel = path.relative(fs.realpathSync(inbox), real),
        stat = fs.statSync(real);
      if (
        rel.startsWith("..") ||
        path.isAbsolute(rel) ||
        !stat.isFile() ||
        stat.nlink > 1
      )
        throw failure(
          "LOCAL_FILE_APPROVAL_REQUIRED",
          "不允许使用上传区外的文件或链接文件",
        );
      const size = stat.size;
      total += size;
      if (total > 100 * 1024 * 1024)
        throw failure("FILE_TOO_LARGE", "本次上传总大小超过 100 MiB");
      return { path: real, name: path.basename(real), size };
    });
  }
  function listFiles() {
    return {
      inbox,
      files: fs
        .readdirSync(inbox, { withFileTypes: true })
        .filter((e) => e.isFile())
        .slice(0, 100)
        .map((e) => {
          const p = path.join(inbox, e.name);
          return { name: e.name, bytes: fs.statSync(p).size, path: p };
        }),
    };
  }
  async function trackDownload(p, download) {
    const id = crypto.randomUUID(),
      name =
        path
          .basename(download.suggestedFilename())
          .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
          .replace(/[. ]+$/g, "")
          .slice(0, 160) || "download";
    const safe = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)
      ? "_" + name
      : name;
    const dest = path.join(outbox, id + "-" + safe);
    const rec = add({
      id,
      type: "download",
      pageId: view.id(p),
      name: safe,
      url: download.url(),
      status: "downloading",
      receivedBytes: 0,
      totalBytes: null,
      path: null,
      at: new Date().toISOString(),
    });
    const job = (async () => {
      try {
        await download.saveAs(dest);
        const err = await download.failure();
        if (err) throw Error(err);
        rec.status = "completed";
        rec.path = dest;
        rec.receivedBytes = fs.statSync(dest).size;
        rec.totalBytes = rec.receivedBytes;
        const hash = crypto.createHash("sha256");
        for await (const chunk of fs.createReadStream(dest)) hash.update(chunk);
        rec.sha256 = hash.digest("hex");
      } catch {
        rec.status = "failed";
        rec.error = "下载未完成；没有返回成功文件";
      } finally {
        state.persist();
        jobs.delete(id);
      }
    })();
    jobs.set(id, { promise: job, download });
  }
  function bind(p) {
    if (bound.has(p)) return;
    bound.add(p);
    p.on("filechooser", (chooser) => {
      pending.set(view.id(p), chooser);
      onFileChooser(p,chooser);
    });
    p.on("download", (d) => trackDownload(p, d).catch(() => {}));
    p.on("close", () => {pending.delete(view.id(p));onChooserChanged();});
    p.on("framenavigated", f => {if(f===p.mainFrame()){pending.delete(view.id(p));onChooserChanged();}});
  }
  context.pages().forEach(bind);
  context.on("page", bind);
  async function init() {
    try {
      downloadSession = await context.browser().newBrowserCDPSession();
      await downloadSession.send("Browser.setDownloadBehavior", {
        behavior: "allowAndName",
        downloadPath: outbox,
        eventsEnabled: true,
      });
      const guids = new Map();
      downloadSession.on("Browser.downloadWillBegin", (e) =>
        guids.set(e.guid, e.url),
      );
      downloadSession.on("Browser.downloadProgress", (e) => {
        const url = guids.get(e.guid),
          r = [...state.data.transfers]
            .reverse()
            .find(
              (x) =>
                x.type === "download" &&
                x.url === url &&
                x.status === "downloading",
            );
        if (r) {
          r.receivedBytes = e.receivedBytes;
          r.totalBytes = e.totalBytes || null;
        }
        if (e.state !== "inProgress") guids.delete(e.guid);
      });
    } catch {
      /* Final counts always come from the actual saved file. */
    }
  }
  async function upload(t, p, files, { choose, wait, onProgress }) {
    const selected = filePaths(files),
      rec = add({
        id: crypto.randomUUID(),
        type: "upload",
        pageId: t.pageId,
        names: selected.map((f) => f.name),
        selectedBytes: selected.reduce((n, f) => n + f.size, 0),
        receivedBytes: null,
        totalBytes: null,
        status: "selecting",
        at: new Date().toISOString(),
      });
    const response = (r) => {
      if (["POST", "PUT"].includes(r.request().method()) && r.status() >= 400)
        rec.networkFailure = {
          code: "UPLOAD_HTTP_ERROR",
          message: "上传期间服务器返回 HTTP " + r.status(),
          status: r.status(),
        };
    };
    const requestFailed = (r) => {
      if (["POST", "PUT"].includes(r.method()))
        rec.networkFailure = {
          code: "UPLOAD_NETWORK_ERROR",
          message: "上传请求连接失败",
        };
    };
    p.on("response", response);
    p.on("requestfailed", requestFailed);
    try {
      const existing = pending.get(t.pageId);
      if (existing) {
        await existing.setFiles(
          selected.map((f) => f.path),
          { timeout: 5000 },
        );
        pending.delete(t.pageId);
      } else await choose(selected.map((f) => f.path));
      rec.status = "attached";
      state.persist();
      if (wait) {
        rec.status = "awaiting_confirmation";
        state.persist();
        await onProgress(wait, () => rec.networkFailure);
        if (rec.networkFailure)
          throw failure(rec.networkFailure.code, rec.networkFailure.message);
        rec.status = "completed";
        rec.confirmed = true;
      } else rec.confirmed = false;
      state.persist();
      return rec;
    } catch (e) {
      rec.status = "failed";
      rec.code = e.code || "UPLOAD_FAILED";
      rec.error = "文件上传没有得到成功确认";
      state.persist();
      throw e;
    } finally {
      p.off("response", response);
      p.off("requestfailed", requestFailed);
    }
  }
  return {
    init,
    rows,
    bind,
    listFiles,
    filePaths,
    upload,
    pending,
    close: async () => {
      const all = [...jobs.values()];
      await Promise.allSettled(all.map((j) => j.download.cancel()));
      await Promise.allSettled(all.map((j) => j.promise));
      await downloadSession?.detach().catch(() => {});
    },
    hasPending: (p) => pending.has(view.id(p)),
  };
}
module.exports = { createAgentFiles };
