'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {SOURCE_COMMIT, EDITION} = require('./native-fingerprint-policy.cjs');
const REQUIRED_CAPABILITIES = ['device-caps-v1', 'fixed-timezone-v1', 'canvas-readout-v1',
  'webgl-readout-v1', 'audio-readout-v1', 'gpu-identity-v1', 'font-pack-v1', 'screen-size-v1', 'origin-exceptions-v1', 'proxy-dns-guard-v1'];

function nativeKernelConfig(root) {
  const config = JSON.parse(fs.readFileSync(path.join(root, 'vendor', 'satloot-chromium-runtime.json'), 'utf8'));
  if (config.edition !== EDITION || config.state !== 'compiled-and-runtime-verified' ||
      config.sourceCommit !== SOURCE_COMMIT || !/^\d+\.\d+\.\d+\.\d+$/.test(config.version || '') ||
      config.executable !== EDITION + '/chrome.exe' || config.manifest !== EDITION + '/runtime-manifest.json' ||
      !/^[a-f0-9]{64}$/.test(config.manifestSha256 || '') || config.autoUpdate !== false ||
      config.updaterIncluded !== false || config.updatePolicy !== 'manual-pinned' ||
      !Array.isArray(config.capabilities) || REQUIRED_CAPABILITIES.some(cap => !config.capabilities.includes(cap)))
    throw Error('原生指纹内核未就绪；保持原环境不变');
  if(config.capabilities.includes('virtual-hardware-v1')){
    const bytes=fs.readFileSync(path.join(root,'app','virtual-hardware-catalog.json'));
    const catalog=JSON.parse(bytes),metadata=config.virtualHardware;
    if(!metadata||metadata.capability!=='virtual-hardware-v1'||
       metadata.catalogSHA256!==crypto.createHash('sha256').update(bytes).digest('hex')||
       JSON.stringify(metadata.gpuPresetIds)!==JSON.stringify(catalog.gpus.map(gpu=>gpu.id))||
       !/^[a-f0-9]{64}$/.test(metadata.runtimeReportSHA256||''))
      throw Error('虚拟硬件目录与原生内核不一致，请安装完整的同一版本');
  }
  const network=config.proxyDnsGuard;
  if(!network||network.capability!=='proxy-dns-guard-v1'||network.wireFormat!=='1,canonical-literal-ip'||
     !/^[a-f0-9]{64}$/.test(network.patchSHA256||'')||!/^[a-f0-9]{64}$/.test(network.runtimeReportSHA256||''))
    throw Error('受控 DNS 内核记录缺失，请完成程序更新');
  return config;
}

function nativeKernelStatus(root = path.resolve(__dirname, '..')) {
  try {
    const {browserRuntimeForProfile,verifyRuntime}=require('./browser-runtime.cjs');
    const runtime=verifyRuntime(browserRuntimeForProfile({fingerprint:{mode:'kernel'}},root));
    return {available:true, edition:EDITION, version:runtime.version, capabilities:runtime.capabilities};
  } catch (error) {
    return {available:false, edition:EDITION, reason:error.code === 'ENOENT' ? '尚未安装已验证的原生指纹内核' : error.message};
  }
}

module.exports = {REQUIRED_CAPABILITIES, nativeKernelConfig, nativeKernelStatus};
