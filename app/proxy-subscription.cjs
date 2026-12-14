'use strict';
const crypto = require('node:crypto');
const {parseBatch} = require('./proxy.cjs');

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_LINES = 5000;
const TIMEOUT_MS = 15000;
const PREVIEW_TTL_MS = 5 * 60 * 1000;
const MAX_PREVIEWS = 8;

class SubscriptionError extends Error {
  constructor(message, code = 'SUBSCRIPTION_ERROR') { super(message); this.name = 'SubscriptionError'; this.code = code; }
}

function subscriptionUrl(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 8192 || /[\\\r\n\t\0]/.test(value)) throw new SubscriptionError('请填写有效的 HTTPS 订阅链接', 'SUBSCRIPTION_URL');
  let url;
  try { url = new URL(value.trim()); } catch { throw new SubscriptionError('订阅链接格式不正确', 'SUBSCRIPTION_URL'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new SubscriptionError('订阅链接需使用 HTTPS，不能包含网址内的账号密码或片段', 'SUBSCRIPTION_URL');
  return url.href;
}

function decodeText(bytes) {
  try { return new TextDecoder('utf-8', {fatal: true}).decode(bytes).replace(/^\uFEFF/, ''); }
  catch { throw new SubscriptionError('订阅内容不是有效的 UTF-8 文本', 'SUBSCRIPTION_FORMAT'); }
}

function plainSubscription(raw) {
  let text = raw.trim();
  if (!text) throw new SubscriptionError('订阅返回了空内容，请检查订阅是否有效', 'SUBSCRIPTION_EMPTY');
  if (/^\s*(?:proxies|proxy-groups|mixed-port|port|rules)\s*:/m.test(text) || /^\s*[{[]/.test(text) || /^\s*</.test(text)) {
    throw new SubscriptionError('请选择分享链接或 Base64 文本订阅；此版暂不支持 Clash YAML、JSON 或网页内容', 'SUBSCRIPTION_FORMAT');
  }
  if (!text.includes('://')) {
    const encoded = text.replace(/\s/g, '').replace(/-/g, '+').replace(/_/g, '/');
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.replace(/=+$/, '').length % 4 === 1) throw new SubscriptionError('仅支持分享链接列表及 Base64 文本订阅', 'SUBSCRIPTION_FORMAT');
    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.toString('base64').replace(/=+$/, '') !== encoded.replace(/=+$/, '')) throw new SubscriptionError('Base64 订阅内容不完整或格式不正确', 'SUBSCRIPTION_FORMAT');
    if (bytes.length > MAX_BYTES) throw new SubscriptionError('订阅内容超过 2 MB，请拆分后导入', 'SUBSCRIPTION_SIZE');
    text = decodeText(bytes).trim();
  }
  if (Buffer.byteLength(text) > MAX_BYTES) throw new SubscriptionError('订阅内容超过 2 MB，请拆分后导入', 'SUBSCRIPTION_SIZE');
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
  if (lines.length > MAX_LINES) throw new SubscriptionError('每次最多导入 5000 条线路，请拆分订阅', 'SUBSCRIPTION_LINES');
  if (!lines.length) throw new SubscriptionError('订阅中没有线路内容', 'SUBSCRIPTION_EMPTY');
  return {text, total: lines.length};
}

// Parser errors are intentionally mapped to static local text: an unexpected
// exception from a URL/parser must never echo a subscription token or URI.
const LINE_MESSAGES = new Set([
  '线路链接过长', 'VMess 分享格式不正确', 'VMess UUID 不正确', '分享链接格式不正确',
  'VLESS UUID 不正确', '暂不支持该 VLESS 加密扩展', '暂不支持带外置插件的 Shadowsocks 链接',
  'Shadowsocks 认证格式不正确', '线路服务器缺失', '线路端口不正确',
  '线路参数含有不安全字符或过长', '不支持这个 TLS 模式', '请使用启用证书校验的安全线路',
  'Reality 线路缺少公钥', '暂不支持这个传输类型（支持 TCP、WS、gRPC、HTTPUpgrade）',
  '仅支持 VLESS、VMess、Trojan、Shadowsocks、HTTP 和 SOCKS 分享链接',
]);

async function fetchSubscription({url} = {}, fetchImpl = globalThis.fetch) {
  const target = subscriptionUrl(url);
  if (typeof fetchImpl !== 'function') throw new SubscriptionError('本机订阅连接暂不可用', 'SUBSCRIPTION_NETWORK');
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => { controller.abort(); reject(new SubscriptionError('读取订阅超过 15 秒，请稍后重试', 'SUBSCRIPTION_TIMEOUT')); }, TIMEOUT_MS);
    timer.unref?.();
  });
  const read = async () => {
    const response = await fetchImpl(target, {
      method: 'GET', headers: {Accept: 'text/plain, application/octet-stream;q=0.9, */*;q=0.1'},
      redirect: 'manual', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', signal: controller.signal,
    });
    if (response.redirected || (response.status >= 300 && response.status < 400) || (response.url && response.url !== target)) throw new SubscriptionError('订阅地址发生跳转，请使用服务商提供的最终 HTTPS 订阅链接', 'SUBSCRIPTION_REDIRECT');
    if (!response.ok) {
      if ([401, 403].includes(response.status)) throw new SubscriptionError('订阅未获授权或已失效，请更新订阅链接', 'SUBSCRIPTION_AUTH');
      throw new SubscriptionError('订阅服务暂时无法读取，请稍后重试', 'SUBSCRIPTION_HTTP');
    }
    const length = Number(response.headers?.get('content-length'));
    if (length > MAX_BYTES) throw new SubscriptionError('订阅内容超过 2 MB，请拆分后导入', 'SUBSCRIPTION_SIZE');
    if (!response.body) throw new SubscriptionError('订阅返回了空内容', 'SUBSCRIPTION_EMPTY');
    let size = 0; const chunks = [];
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > MAX_BYTES) throw new SubscriptionError('订阅内容超过 2 MB，请拆分后导入', 'SUBSCRIPTION_SIZE');
      chunks.push(Buffer.from(chunk));
    }
    const {text, total} = plainSubscription(decodeText(Buffer.concat(chunks)));
    let parsed;
    try { parsed = parseBatch(text); } catch { throw new SubscriptionError('订阅线路格式不正确，请选择分享链接文本格式', 'SUBSCRIPTION_FORMAT'); }
    return {text, summary: {total, valid: parsed.nodes.length, invalid: parsed.errors.length},
      errors: parsed.errors.map(item => ({line: item.line, error: LINE_MESSAGES.has(item.error) ? item.error : '此行不是支持的有效分享链接'}))};
  };
  try { return await Promise.race([read(), timeout]); }
  catch (error) {
    controller.abort();
    if (error instanceof SubscriptionError) throw error;
    throw new SubscriptionError(controller.signal.aborted && error?.name === 'AbortError' ? '读取订阅已中断，请重新预览' : '无法读取订阅，请检查网络与链接后重试', 'SUBSCRIPTION_NETWORK');
  } finally { clearTimeout(timer); }
}

function createSubscriptionPreviews({fetchImpl = globalThis.fetch, now = Date.now} = {}) {
  const previews = new Map(); let pending = 0;
  function purge() { for (const [id, item] of previews) if (item.expiresAt <= now()) previews.delete(id); }
  return {
    async preview(input) {
      purge();
      if (pending >= 2) throw new SubscriptionError('已有订阅正在读取，请稍后再试', 'SUBSCRIPTION_BUSY');
      pending++;
      try {
        const fetched = await fetchSubscription(input, fetchImpl);
        purge();
        while (previews.size >= MAX_PREVIEWS) previews.delete(previews.keys().next().value);
        const previewId = crypto.randomBytes(24).toString('base64url'), expiresAt = now() + PREVIEW_TTL_MS;
        previews.set(previewId, {text: fetched.text, expiresAt});
        return {previewId, expiresAt: new Date(expiresAt).toISOString(), summary: fetched.summary,
          errors: fetched.errors.slice(0, 30), omittedErrors: Math.max(0, fetched.errors.length - 30)};
      } finally { pending--; }
    },
    consume(previewId) {
      purge();
      if (typeof previewId !== 'string' || !/^[A-Za-z0-9_-]{32}$/.test(previewId)) throw new SubscriptionError('订阅预览已失效，请重新预览', 'SUBSCRIPTION_EXPIRED');
      const value = previews.get(previewId);
      if (!value) throw new SubscriptionError('订阅预览已失效或已导入，请重新预览', 'SUBSCRIPTION_EXPIRED');
      previews.delete(previewId);
      return value.text;
    },
    discard(previewId) { previews.delete(previewId); return {ok: true}; },
    clear() { previews.clear(); },
  };
}

module.exports = {fetchSubscription, createSubscriptionPreviews, SubscriptionError};
