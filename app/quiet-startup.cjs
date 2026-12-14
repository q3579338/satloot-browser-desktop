'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const run=promisify(execFile);

async function showQuietly(window){
 // Keep both an already visible window and an already minimized window as-is.
 if(window.isDestroyed())return;
 if(window.isVisible()||window.isMinimized()){
  return;
 }
 const folder=path.join(__dirname,'native'),file=path.join(folder,'quiet-startup.exe');
 const manifest=JSON.parse(fs.readFileSync(path.join(folder,'quiet-startup.json'),'utf8'));
 if(crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')!==manifest.sha256)throw Error('静默启动组件校验失败');
 window.setSkipTaskbar(false);
 // Keep activation disabled through the first show, including any startup-info
 // supplied by a desktop shortcut. Re-enable normal user interaction afterwards.
 window.setFocusable(false);
 try{
  // Let Electron initialize its Views/WebContents surface before native show
  // state changes. Showing only the HWND leaves a blank client area on restore
  // even though DOM reads and webContents.capturePage look healthy.
  window.showInactive();
  const handle=window.getNativeWindowHandle().readBigUInt64LE().toString();
  await run(file,[handle,String(process.pid)],{windowsHide:true,timeout:6000});
  if(!window.isDestroyed()&&!window.isMinimized())throw Error('静默启动未进入最小化状态');
 }finally{if(!window.isDestroyed())window.setFocusable(true);}
}

// A deliberate open request must recover a background manager through Electron,
// including its renderer surface, taskbar entry and input eligibility. A native
// HWND show alone can leave a visible-but-disabled, unpainted Electron window.
function showRequested(window,{activate=false}={}){
 if(window.isDestroyed())return;
 // Only an explicit user-facing launcher requests activation. Background
 // launches never enter this branch and keep their existing quiet behavior.
 if(activate){
  window.setSkipTaskbar(false);
  window.setFocusable(true);
  if(window.isMinimized())window.restore();
  // Initialize the visible surface even when the launching process supplied
  // SW_HIDE. A first show() alone can inherit that Windows startup state.
  window.showInactive();
  window.show();
  window.focus();
  return;
 }
 // A visible manager is already interactive. Changing focusability after show
 // can re-activate Electron's native widget and briefly steal focus from a
 // fullscreen app. Prepare focusability while hidden, then only show inactive.
 // A user's minimized window must also remain minimized on background calls.
 if(window.isVisible()||window.isMinimized())return;
 window.setSkipTaskbar(false);
 window.setFocusable(true);
 window.showInactive();
}
function activationRequested(argv=[]){
 // Process creation alone does not prove that the user requested activation.
 // Keep shortcuts, reconnects and workspace links quiet by default. Explicit
 // manager activation is still available for an intentional foreground open.
 return argv.includes('--activate-manager')&&
  !['--background','--snapshot','--request','--profile'].some(flag=>argv.includes(flag));
}
module.exports={showQuietly,showRequested,activationRequested};
