'use strict';
// Native policies belong to a separate, explicitly selected kernel. Nothing in
// this module migrates a profile or adds switches to genuine Chrome.
const {savedTimezone} = require('./timezone-policy.cjs');
const SOURCE_COMMIT = 'd0c02bfad08ec92a6ffcf989e53cd995e6381a4c';
const EDITION = 'satloot-chromium';
const FONT_PACK = 'noto-basic-v1';
const MEMORY_CAPS = new Set([2, 4, 8, 16, 32]);

function nativeFingerprintSettings(input) {
  const value = input ?? {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('原生指纹配置不正确');
  for (const key of Object.keys(value)) if (!['cpuCap', 'memoryCapGiB', 'gpuIdentity', 'fontPack', 'screen', 'virtualHardware'].includes(key)) throw Error('未知的原生指纹设置');
  const virtualHardware=value.virtualHardware==null?null:require('./virtual-hardware.cjs').virtualHardwareSettings(value.virtualHardware);
  const cpuCap = virtualHardware?.cpuThreads ?? (value.cpuCap === undefined ? 8 : value.cpuCap);
  const memoryCapGiB = virtualHardware?.memoryGiB ?? (value.memoryCapGiB === undefined ? 8 : value.memoryCapGiB);
  if (cpuCap !== null && (!Number.isInteger(cpuCap) || cpuCap < 1 || cpuCap > 128)) throw Error('CPU 核数上限须为 1–128 的整数');
  if (memoryCapGiB !== null && !MEMORY_CAPS.has(memoryCapGiB)) throw Error('内存上限须为 2、4、8、16 或 32 GB');
  const gpuIdentity = value.gpuIdentity === undefined ? true : value.gpuIdentity;
  if (typeof gpuIdentity !== 'boolean') throw Error('显卡隐私设置必须为开启或关闭');
  const fontPack = value.fontPack === undefined ? FONT_PACK : value.fontPack;
  if (fontPack !== null && fontPack !== FONT_PACK) throw Error('只支持已固定的字体包');
  const screen = value.screen === undefined ? {width:1920,height:1080} : value.screen;
  if (screen !== null && (!screen || typeof screen !== 'object' || Array.isArray(screen) ||
      Object.keys(screen).some(key=>!['width','height'].includes(key)) ||
      ![screen.width,screen.height].every(n=>Number.isInteger(n)&&n>=320&&n<=16384))) throw Error('屏幕尺寸须为 320–16384 的整数');
  return {cpuCap, memoryCapGiB, gpuIdentity:virtualHardware?true:gpuIdentity, fontPack, screen:screen===null?null:{width:screen.width,height:screen.height},...(virtualHardware?{virtualHardware}:{})};
}

function nativeFingerprintArguments(profile, runtime) {
  if (profile?.fingerprint?.mode !== 'kernel' || runtime?.edition !== EDITION) throw Error('原生指纹环境与内核不一致');
  if (runtime.state !== 'compiled-and-runtime-verified' || runtime.sourceCommit !== SOURCE_COMMIT) throw Error('原生指纹内核尚未完成编译与运行验证');
  const fingerprint = profile.fingerprint;
  if (!/^[a-f0-9]{64}$/.test(fingerprint.seed || '')) throw Error('指纹种子格式不正确');
  // Load lazily to keep the settings normalizer independent of fingerprint.cjs.
  const {features, exceptions} = require('./fingerprint.cjs').fingerprintSettings(fingerprint);
  const native = nativeFingerprintSettings(fingerprint.native);
  const capabilities = new Set(runtime.capabilities || []);
  const args = [];
  function add(capability, argument) {
    if (!capabilities.has(capability)) throw Error('此内核尚未验证所需功能：' + capability);
    args.push(argument);
  }
  if(native.virtualHardware){const v=native.virtualHardware;add('virtual-hardware-v1',`--satloot-virtual-hardware=1,${v.gpuId},${v.cpuThreads},${v.memoryGiB}`);}
  else if (native.cpuCap !== null || native.memoryCapGiB !== null)
    add('device-caps-v1', `--satloot-device-caps=1,${native.cpuCap ?? 0},${native.memoryCapGiB ?? 0}`);
  add('fixed-timezone-v1', '--satloot-timezone=1,' + savedTimezone(profile));
  if (features.canvas) add('canvas-readout-v1', '--satloot-canvas-readout=1,' + fingerprint.seed);
  if (features.webgl) add('webgl-readout-v1', '--satloot-webgl-readout=1,' + fingerprint.seed);
  if (features.audio) add('audio-readout-v1', '--satloot-audio-readout=1,' + fingerprint.seed);
  if (native.gpuIdentity&&!native.virtualHardware) add('gpu-identity-v1', '--satloot-gpu-identity=1');
  if (native.fontPack) add('font-pack-v1', '--satloot-font-pack=' + native.fontPack);
  if (native.screen) add('screen-size-v1', `--satloot-screen=1,${native.screen.width},${native.screen.height}`);
  if (features.canvas || features.webgl || features.audio || native.gpuIdentity || native.screen)
    add('origin-exceptions-v1', '--satloot-canvas-exceptions=1,' + exceptions.join(','));
  return args;
}

module.exports = {SOURCE_COMMIT, EDITION, FONT_PACK, nativeFingerprintSettings, nativeFingerprintArguments};
