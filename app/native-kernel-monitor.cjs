'use strict';
// Verify the optional program bundle away from Electron's UI thread. This
// worker reads only runtime program resources and keeps the hash metadata cache
// alive between checks. It never opens a browser or a profile directory.
const fs = require('node:fs');
const path = require('node:path');
const {Worker, isMainThread, parentPort, workerData} = require('node:worker_threads');
const {EDITION} = require('./native-fingerprint-policy.cjs');

if (!isMainThread && workerData?.kind === 'satloot-native-kernel-monitor') {
  const {nativeKernelStatus} = require('./native-kernel-catalog.cjs');
  parentPort.on('message', request => {
    if (request === 'verify') parentPort.postMessage(nativeKernelStatus(workerData.root));
  });
}

function createNativeKernelMonitor(root, changed = () => {}) {
  root = path.resolve(root);
  let worker = null, pending = null, resolvePending = null, started = false, closed = false;
  let status = {available:false, edition:EDITION, checking:true, reason:'正在后台准备原生指纹内核'};
  function settle(next) {
    status = {...next, checking:false};
    const resolve = resolvePending;
    resolvePending = null; pending = null;
    worker?.unref();
    resolve?.(status);
    if (!closed) changed(status);
    return status;
  }
  function verify() {
    if (closed) return Promise.resolve({available:false,edition:EDITION,reason:'原生内核检查已关闭'});
    started = true;
    if (pending) return pending;
    if (!fs.existsSync(path.join(root, 'vendor', 'satloot-chromium-runtime.json')))
      return Promise.resolve(settle({available:false,edition:EDITION,reason:'尚未安装已验证的原生指纹内核'}));
    pending = new Promise(resolve => { resolvePending = resolve; });
    const result = pending;
    try {
      if (!worker) {
        const instance = new Worker(__filename, {workerData:{kind:'satloot-native-kernel-monitor',root},execArgv:[]});
        worker = instance;
        instance.on('message', next => { if (worker === instance && pending) settle(next); });
        const failed = () => {
          if (worker !== instance) return;
          worker = null;
          settle({available:false,edition:EDITION,reason:'原生内核准备未完成，请重试'});
        };
        instance.on('error', failed);
        instance.on('exit', failed);
        instance.unref();
      }
      worker.ref();
      worker.postMessage('verify');
    } catch {
      worker?.terminate(); worker = null;
      settle({available:false,edition:EDITION,reason:'原生内核准备未完成，请重试'});
    }
    return result;
  }
  function read() { if (!started) void verify(); return status; }
  function close() {
    closed = true;
    const instance = worker; worker = null;
    settle({available:false,edition:EDITION,reason:'原生内核检查已关闭'});
    return instance?.terminate();
  }
  return {read, verify, close};
}

module.exports = {createNativeKernelMonitor};
