'use strict';
const path = require('node:path');
const fs = require('node:fs');
const {copyRuntime, checksum} = require('./import-runtime.cjs');
const root = path.resolve(__dirname,'..');
const {version, main, name, devDependencies} = require('../package.json');
const output = path.join(root, 'release', 'SATLOOT-Browser-' + version + '-windows-x64');
const client = path.join(output, 'resources/app');
if (fs.existsSync(output)) throw Error('Output already exists: ' + output);
const electron = path.join(root, 'node_modules/electron/dist');
if (fs.readFileSync(path.join(electron,'version'),'utf8').trim() !== devDependencies.electron) throw Error('Electron version mismatch');
for (const rel of ['dist/index.html', 'app/native/manual/manifest.json', main, 'app/native/manifest.json']) fs.accessSync(path.join(root, rel));
function tree(dir) {
  return fs.readdirSync(dir, {withFileTypes:true}).sort((a,b) => a.name < b.name ? -1 : 1).flatMap(e => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return tree(p);
    if (!e.isFile() || /^(data|profiles|\.env|\.git|Local State|Cookies|Login Data|\.private)$/i.test(e.name) || /\.(?:pfx|pem|key|enc|log|slb|db|sqlite|bak)$/i.test(e.name)) throw Error('Unexpected entry: ' + p);
    return [p];
  });
}
function copy(file, dest) {
  fs.mkdirSync(path.dirname(dest), {recursive:true});
  fs.copyFileSync(file, dest, fs.constants.COPYFILE_EXCL);
}
for (const file of tree(electron)) {
  const rel = path.relative(electron, file);
  copy(file, path.join(output, rel === 'electron.exe' ? 'SATLOOT Browser.exe' : rel));
}
for (const folder of ['app', 'dist', 'cloud-server', 'node_modules/playwright-core', 'vendor/licenses']) {
  for (const file of tree(path.join(root, folder))) copy(file, path.join(client, path.relative(root,file)));
}
for (const rel of ['vendor/satloot-chromium-runtime.json','vendor/sing-box-upstream.json',
  ...['browserctl','mcp-server','task-mcp-server','project-signature-trust','task-close','connect-codex'].map(n=>'scripts/'+n+'.cjs')]) {
  copy(path.join(root,rel),path.join(client,rel));
}
copyRuntime(root, client);
fs.writeFileSync(path.join(client,'package.json'),JSON.stringify({name,version,main,license:'MIT'},null,2));
for (const rel of ['README.md','THIRD-PARTY-NOTICES.md','LICENSE']) copy(path.join(root,rel),path.join(output,rel==='LICENSE'?'SATLOOT-LICENSE.txt':rel));
fs.writeFileSync(path.join(output,'启动浏览器.cmd'),'@echo off\r\nstart "" "%~dp0SATLOOT Browser.exe" --show-manager\r\n');
const files = tree(output).map(file => ({file:path.relative(output,file).split(path.sep).join('/'),size:fs.statSync(file).size,sha256:checksum(file)}));
fs.writeFileSync(path.join(output,'package-manifest.json'),JSON.stringify({version,distribution:'public',files},null,2));
console.log('Portable:', output, files.length);
