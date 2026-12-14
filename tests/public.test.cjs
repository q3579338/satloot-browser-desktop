'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const {browserRuntime} = require('../app/browser-runtime.cjs');
const {DEFAULT_WALLETS} = require('../app/wallet-defaults.cjs');
const root = path.resolve(__dirname,'..');
test('desktop uses its own kernel without reassigning previous Chrome profiles', () => {
  assert.equal(browserRuntime(root).edition, 'satloot-chromium');
  assert.equal(browserRuntime(root,{fingerprint:{mode:'kernel'}}).edition, 'satloot-chromium');
  for (const mode of ['protected','native','privacy']) assert.throws(() => browserRuntime(root,{fingerprint:{mode}}));
  assert.equal(DEFAULT_WALLETS.length, 0);
});
test('runtime and source patch manifests agree with the chosen Chromium revision', () => {
  const runtime = require('../vendor/satloot-chromium-runtime.json');
  const series = require('../kernel-development/series.json');
  assert.equal(runtime.sourceCommit, series.sourceCommit);
  assert.equal(series.applied.length, 30);
  for(const entry of series.applied) {
    const content = fs.readFileSync(path.join(root,'kernel-development',entry.path));
    assert.equal(crypto.createHash('sha256').update(content).digest('hex'),entry.sha256);
  }
  assert.equal(require('../scripts/runtime-lock.json')['vendor/'+runtime.manifest],runtime.manifestSha256);
});

test('extension manager only offers available installation flows', () => {
  const view = fs.readFileSync(path.join(root,'src','ExtensionsPanel.jsx'),'utf8');
  assert.doesNotMatch(view,/provider\s*\+\s*['"]\.install|walletInstallPending|暂缓安装钱包/);
  assert.match(view,/extensions\.install/);
});
