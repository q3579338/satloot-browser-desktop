'use strict';

const net = require('node:net');

function proxyFailure(code, message) {
  return Object.assign(new Error(message), { code });
}

function runtimeProxyEndpoint(selectedProxy) {
  if (!selectedProxy?.server) return null;
  let endpoint;
  try { endpoint = new URL(selectedProxy.server); }
  catch { throw proxyFailure('NETWORK_PROXY_INVALID', '代理地址无效，已阻止浏览器启动'); }
  const hostname = endpoint.hostname.replace(/^\[|\]$/g, '');
  if (!['http:', 'https:', 'socks5:'].includes(endpoint.protocol) ||
      !hostname || (!net.isIP(hostname) && !/^[a-z0-9_.-]+$/i.test(hostname)) ||
      endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
      (endpoint.pathname && endpoint.pathname !== '/')) {
    throw proxyFailure('NETWORK_PROXY_INVALID', '代理地址无效，已阻止浏览器启动');
  }
  return { endpoint, hostname };
}

// selectedProxy is the actual browser endpoint, after startRoute() if used.
// A saved route id, a system proxy preference, or an unstarted route is not an
// endpoint. Both manual and automated launchers must call this after selection.
function browserNetworkArguments(profile = {}, options = {}) {
  const { requireProxy = false, strict = false, runtime } = options;
  const selectedProxy = Object.hasOwn(options, 'selectedProxy')
    ? options.selectedProxy : profile.route ? null : profile.proxy;
  const selected = runtimeProxyEndpoint(selectedProxy);
  if ((requireProxy || strict) && !selected) {
    throw proxyFailure('NETWORK_PROXY_REQUIRED', '此环境需要明确选择且成功启动的代理，已阻止系统代理或直连');
  }
  const args = [];
  if (strict || profile.webrtc !== 'default') {
    // Desktop Chrome reads this through ChromeCommandLinePrefStore. The older
    // content-shell/Electron force-* switch alone did not restrict ICE in the
    // pinned native Chromium runtime (verified by the local STUN/ICE fixture).
    args.push('--webrtc-ip-handling-policy=disable_non_proxied_udp');
  }
  if (selected) args.push('--proxy-bypass-list=<-loopback>');
  if (strict) {
    args.push('--disable-quic', '--dns-prefetch-disable');
    if(runtime?.edition==='satloot-chromium'||profile.fingerprint?.mode==='kernel'){
      if(runtime?.edition!=='satloot-chromium'||!runtime.capabilities?.includes('proxy-dns-guard-v1'))
        throw proxyFailure('NETWORK_KERNEL_REQUIRED','当前原生内核尚不支持受控 DNS，请完成程序更新后再打开');
      if(!net.isIP(selected.hostname))
        throw proxyFailure('NETWORK_PROXY_UNPREPARED','代理入口尚未准备完成，已阻止本机域名解析');
      // NetworkContext enforces this policy internally. Do not suppress the
      // generic bad-flags infobar or pass the warning-generating switch.
      args.push('--satloot-proxy-dns=1,'+selected.hostname);
    }else{
      // The compatibility setup path remains unchanged. It uses an offline
      // loopback sink; this is not applied to normal compatibility browsing.
      args.push('--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE ' + selected.endpoint.hostname);
    }
  }
  return args;
}

module.exports = { browserNetworkArguments,runtimeProxyEndpoint };
