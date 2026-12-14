const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
function dataRoot(root=path.resolve(__dirname,'..')){
 const portable=path.resolve(root,'../..');
 return path.join(fs.existsSync(path.join(portable,'SATLOOT Browser.exe'))?portable:root,'data');
}
function readJson(file){try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch{return null;}}
// Only exact product identities are accepted; arbitrary tool/list callers must
// not become a WorkBuddy (or Codex) connection merely by starting the server.
function identifyClient(info){
 const name=typeof info?.name==='string'?info.name.trim().toLowerCase():'';
 const names={workbuddy:'workbuddy',codex:'codex','codex-mcp-client':'codex','codex desktop':'codex'};
 return Object.hasOwn(names,name)?names[name]:null;
}
// A fresh heartbeat proves an initialized MCP transport. It does not prove a
// website is logged in or that any pending operation has succeeded.
function status(root,client='codex'){
 if(!['codex','workbuddy','grok'].includes(client))throw Error('不支持的 AI 客户端');
 const configured=readJson(path.join(root,client+'-connection.json'));
 const dir=path.join(root,'.'+client+'-sessions'),now=Date.now();let sessions=[];
 // Names start with process ids, not creation times. Taking the final names
 // before inspecting heartbeats hid a live Codex session once old records had
 // accumulated. An idle initialized transport keeps its own real heartbeat;
 // neither lastCallAt nor rewriting the configuration should disconnect it.
 try{sessions=fs.readdirSync(dir).filter(n=>/^\d+-[a-f\d-]+\.json$/.test(n)).map(n=>readJson(path.join(dir,n))).filter(s=>s&&s.initialized===true&&now-Date.parse(s.seenAt)<60000&&Date.parse(s.seenAt)<=now+5000);}catch{}
 const live=sessions.sort((a,b)=>Date.parse(b.seenAt)-Date.parse(a.seenAt))[0];
 return {configured:!!configured,configuredAt:configured?.configuredAt||null,phase:live?'connected':configured?'waiting':'unconfigured',
  connectedAt:live?.connectedAt||null,lastSeenAt:live?.seenAt||null,lastCallAt:live?.lastCallAt||null,lastCallOk:live?.lastCallOk??null};
}
function session(root,client='codex'){
 if(!['auto','codex','workbuddy','grok'].includes(client))throw Error('不支持的 AI 客户端');
 let dir,file;
 let timer=null,record=null;
 const write=()=>{if(!record)return;try{fs.mkdirSync(dir,{recursive:true});record.seenAt=new Date().toISOString();const tmp=file+'.tmp';fs.writeFileSync(tmp,JSON.stringify(record),{mode:0o600});fs.renameSync(tmp,file);}catch{}};
 return {initialized(info){if(record)return;const identified=identifyClient(info);
   // An explicit legacy flag remains usable with clients that omit clientInfo,
   // but a recognized contradictory identity never produces a success badge.
   if(identified&&client!=='auto'&&identified!==client)return;
   const selected=client==='auto'?identified:client;if(!selected)return;
   dir=path.join(root,'.'+selected+'-sessions');file=path.join(dir,process.pid+'-'+crypto.randomUUID()+'.json');
   record={initialized:true,connectedAt:new Date().toISOString()};write();timer=setInterval(write,15000);timer.unref();},
  called(ok){if(!record)return;record.lastCallAt=new Date().toISOString();record.lastCallOk=!!ok;write();},
  close(){clearInterval(timer);record=null;try{if(file)fs.unlinkSync(file);}catch{}}};
}
module.exports={dataRoot,status,session,identifyClient};
