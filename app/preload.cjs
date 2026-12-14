const {contextBridge,ipcRenderer}=require('electron');
let pendingOpen=null;const openCallbacks=new Set();
let pendingWorkspace=false;const workspaceCallbacks=new Set();
const startupCallbacks=new Set(),sitePasswordCallbacks=new Set(),pendingSitePasswords=[];
ipcRenderer.on('satloot:site-password-prompt',(_,value)=>{if(!sitePasswordCallbacks.size)pendingSitePasswords.push(value);else for(const callback of sitePasswordCallbacks)callback(value);});
ipcRenderer.on('satloot:startup-settings',()=>{for(const callback of startupCallbacks)callback();});
ipcRenderer.on('satloot:open',(_,id)=>{if(!openCallbacks.size)pendingOpen=id;else for(const callback of openCallbacks)callback(id);});
ipcRenderer.on('satloot:workspace',()=>{if(!workspaceCallbacks.size)pendingWorkspace=true;else for(const callback of workspaceCallbacks)callback();});
contextBridge.exposeInMainWorld('satloot',{
 call:(action,input={})=>ipcRenderer.invoke('satloot:manager',{action,input}),
 onSitePasswordPrompt:callback=>{sitePasswordCallbacks.add(callback);for(const value of pendingSitePasswords.splice(0))queueMicrotask(()=>callback(value));return()=>sitePasswordCallbacks.delete(callback);},
 onTaskStarted:callback=>{const f=(_,value)=>callback(value);ipcRenderer.on('satloot:task-started',f);return()=>ipcRenderer.removeListener('satloot:task-started',f);},
 onStartupSettings:callback=>{startupCallbacks.add(callback);return()=>startupCallbacks.delete(callback);},
 onWorkspace:callback=>{workspaceCallbacks.add(callback);if(pendingWorkspace){pendingWorkspace=false;queueMicrotask(callback);}return()=>workspaceCallbacks.delete(callback);},
 onOpen:callback=>{openCallbacks.add(callback);if(pendingOpen){const id=pendingOpen;pendingOpen=null;queueMicrotask(()=>callback(id));}return()=>openCallbacks.delete(callback);},
 onView:callback=>{const f=(_,value)=>callback(value);ipcRenderer.on('satloot:view',f);return()=>ipcRenderer.removeListener('satloot:view',f);},
 onUpdate:callback=>{const f=(_,update)=>callback(update);ipcRenderer.on('satloot:update',f);return()=>ipcRenderer.removeListener('satloot:update',f);}
});
