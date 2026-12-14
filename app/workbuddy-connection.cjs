'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

function ordinary(file, directory = false) {
  if (!fs.existsSync(file)) return;
  const st = fs.lstatSync(file);
  if (st.isSymbolicLink() || (directory ? !st.isDirectory() : !st.isFile() || st.nlink !== 1))
    throw Error('WorkBuddy 配置路径含有链接或异常文件，未更改配置');
}
function atomic(file, value) {
  const tmp = file + '.satloot-' + crypto.randomUUID() + '.tmp';
  try { fs.writeFileSync(tmp, value, {mode:0o600, flag:'wx'}); fs.renameSync(tmp, file); }
  finally { try { fs.unlinkSync(tmp); } catch {} }
}
// Invoked only by the user's connection button. Never starts WorkBuddy or an AI task.
function configure({appRoot, executable, dataRoot, electron = false, home = os.homedir()}) {
  const folder = path.join(home, '.workbuddy'), file = path.join(folder, 'mcp.json');
  ordinary(home, true); ordinary(folder, true); ordinary(file);
  const script = path.join(appRoot, 'scripts', 'mcp-server.cjs');
  if (!path.isAbsolute(executable) || !fs.existsSync(executable) || !fs.existsSync(script))
    throw Error('SATLOOT 本机工具程序不完整，请重新安装程序');
  let raw = null, config = {};
  if (fs.existsSync(file)) {
    if (fs.statSync(file).size > 1024 * 1024) throw Error('WorkBuddy 配置过大，未更改配置');
    raw = fs.readFileSync(file, 'utf8');
    try { config = JSON.parse(raw.replace(/^\uFEFF/, '')); }
    catch { throw Error('WorkBuddy 的 mcp.json 格式不正确，请先在 WorkBuddy 中修复；原文件已保留'); }
  }
  if (!config || typeof config !== 'object' || Array.isArray(config) ||
      (config.mcpServers !== undefined && (!config.mcpServers || typeof config.mcpServers !== 'object' || Array.isArray(config.mcpServers))))
    throw Error('WorkBuddy 工具配置结构不正确，原文件已保留');
  const entry = {command:executable, args:[script, '--client=workbuddy'], ...(electron ? {env:{ELECTRON_RUN_AS_NODE:'1'}} : {})};
  const existing = config.mcpServers?.satloot_browser;
  if (existing && (existing.command !== executable || existing.args?.[0] !== script))
    throw Error('WorkBuddy 已有其他 satloot_browser 配置，未覆盖；请先核对该服务');
  fs.mkdirSync(folder, {recursive:true});
  if (raw !== null) fs.writeFileSync(file + '.satloot-backup-' + crypto.randomUUID(), raw, {mode:0o600, flag:'wx'});
  const next = {...config, mcpServers:{...config.mcpServers, satloot_browser:entry}};
  atomic(file, JSON.stringify(next, null, 2) + '\n');
  // A settings write is not a transport handshake. The UI remains waiting until initialized.
  fs.mkdirSync(dataRoot, {recursive:true});
  atomic(path.join(dataRoot, 'workbuddy-connection.json'), JSON.stringify({configuredAt:new Date().toISOString(),server:'satloot_browser',localStdio:true}));
  return {ok:true,configured:true,configurationPath:file,scope:'user',taskStarted:false};
}
module.exports = {configure};
