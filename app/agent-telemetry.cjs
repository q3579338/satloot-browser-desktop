const fs = require("node:fs"),
  path = require("node:path"),
  crypto = require("node:crypto");
// Only protocol metadata is accepted here. Never pass request objects, page
// content, selectors, filenames, credentials or error messages to this module.
function record(root, event) {
  const directory = path.join(root, ".ai-metrics");
  fs.mkdirSync(directory, { recursive: true });
  const tag = (v, n) =>
    typeof v === "string" && new RegExp("^[a-zA-Z0-9_-]{1," + n + "}$").test(v)
      ? v
      : null;
  const item = {
    at: new Date().toISOString(),
    callId:
      typeof event.callId === "string" && /^[a-f\d-]{36}$/i.test(event.callId)
        ? event.callId
        : crypto.randomUUID(),
    tool: tag(event.tool, 40),
    method: tag(event.method, 40),
    profileId:
      typeof event.profileId === "string" &&
      /^[a-f\d-]{36}$/i.test(event.profileId)
        ? event.profileId
        : null,
    projectId:
      typeof event.projectId === "string" &&
      event.projectId.length <= 100 &&
      !/[\x00-\x1f]/.test(event.projectId)
        ? event.projectId
        : null,
    ok: event.ok === true,
    code: tag(event.code, 60),
    elapsedMs: Math.max(0, Math.round(Number(event.elapsedMs) || 0)),
    controlRoundTrips: Math.max(
      0,
      Math.min(3, Number(event.controlRoundTrips) || 0),
    ),
    retries: Math.max(0, Math.min(20, Number(event.retries) || 0)),
    needsUser: event.needsUser === true,
  };
  fs.appendFileSync(
    path.join(directory, item.at.slice(0, 10) + ".jsonl"),
    JSON.stringify(item) + "\n",
    { mode: 0o600 },
  );
}
function summary(root, { projectId, profileId } = {}) {
  const directory = path.join(root, ".ai-metrics"),
    result = {
      window: "latest 7 daily logs",
      toolCalls: 0,
      controlCommands: 0,
      controlRoundTrips: 0,
      failures: 0,
      retries: 0,
      interventionRequests: 0,
      elapsedMs: 0,
      truncated: false,
    };
  if (!fs.existsSync(directory)) return result;
  const ids = new Set();
  for (const name of fs
    .readdirSync(directory)
    .filter((n) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(n))
    .sort()
    .slice(-7)) {
    const file = path.join(directory, name),
      size = fs.statSync(file).size,
      limit = 4 * 1024 * 1024,
      bytes = Buffer.alloc(Math.min(size, limit)),
      fd = fs.openSync(file, "r");
    try {
      fs.readSync(fd, bytes, 0, bytes.length, Math.max(0, size - limit));
    } finally {
      fs.closeSync(fd);
    }
    const lines = bytes.toString("utf8").split("\n");
    if (size > limit) {
      lines.shift();
      result.truncated = true;
    }
    for (const line of lines) {
      let e;
      try {
        e = JSON.parse(line);
      } catch {
        continue;
      }
      if (
        (projectId && e.projectId !== projectId) ||
        (profileId && e.profileId !== profileId)
      )
        continue;
      ids.add(e.callId);
      result.controlCommands++;
      result.controlRoundTrips += e.controlRoundTrips || 0;
      result.elapsedMs += e.elapsedMs || 0;
      result.retries += e.retries || 0;
      if (!e.ok) result.failures++;
      if (e.needsUser) result.interventionRequests++;
    }
  }
  result.toolCalls = ids.size;
  return result;
}
module.exports = { record, summary };
