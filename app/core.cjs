const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const zlib=require('node:zlib');
const MAGIC=Buffer.from('SATLOOT1\n');
const MAX_RAW=256*1024*1024,MAX_PACKAGE=384*1024*1024;
const now=()=>new Date().toISOString();
const id=()=>crypto.randomUUID();
function checkId(value){if(typeof value!=='string'||!/^[a-f0-9-]{36}$/.test(value))throw Error('环境编号不正确');return value;}
function plain(value,max=200){return String(value??'').trim().slice(0,max);}
function webUrl(value,{empty=true}={}){
 if(!value&&empty)return '';
 let u;try{u=new URL(value);}catch{throw Error('请输入完整的 http:// 或 https:// 网址');}
 if(!['https:','http:'].includes(u.protocol)||u.username||u.password)throw Error('只支持不含账号密码的 HTTP / HTTPS 网址');
 return u.href;
}
function workspaceUrl(value){const u=new URL(webUrl(value,{empty:false}));if(u.search||u.hash||u.protocol!=='https:'&&!['127.0.0.1','localhost','[::1]'].includes(u.hostname))throw Error('远程工作台需要 HTTPS；本机可用 http://127.0.0.1:端口');return u.href;}
function normalizeProfile(input,old={}){
 const name=plain(input.name,80);if(!name)throw Error('请填写环境名称');
 const locale=plain(input.locale||'zh-CN',32);try{new Intl.Locale(locale);}catch{throw Error('语言代码不正确');}
 const timezone=require('./timezone-policy.cjs').canonicalTimezone(Object.hasOwn(input,'timezone')?input.timezone:old.timezone??'Asia/Shanghai');
 const timezoneOrigin=old.id?(timezone===require('./timezone-policy.cjs').savedTimezone(old)?old.timezoneOrigin||'saved':'manual'):input.timezoneOrigin==='proxy-at-creation'?'proxy-at-creation':'manual';
 const width=Number(input.width||1280),height=Number(input.height||800);
 if(!Number.isInteger(width)||!Number.isInteger(height)||width<640||width>3840||height<480||height>2160)throw Error('窗口尺寸范围为 640–3840 × 480–2160');
 const proxy={server:'',username:'',password:''};
 if(input.proxy?.server){
  let u;try{u=new URL(input.proxy.server);}catch{throw Error('代理格式如 http://127.0.0.1:7890');}
  if(!['http:','https:','socks5:'].includes(u.protocol)||u.username||u.password||u.search||u.hash||!u.hostname||u.pathname&&u.pathname!=='/')throw Error('代理仅支持 HTTP、HTTPS、SOCKS5；账号密码单独填写');
  proxy.server=u.origin==='null'?`socks5://${u.host}`:u.origin;
  proxy.username=plain(input.proxy.username,256);proxy.password=String(input.proxy.password??'').slice(0,1024);
  if(u.protocol==='socks5:'&&(proxy.username||proxy.password))throw Error('当前内核的 SOCKS5 暂不支持账号密码，请使用 HTTP 认证代理');
 }
 const userAgent=plain(input.userAgent,512);if(/[\r\n]/.test(userAgent))throw Error('User-Agent 不能包含换行');
 const extensions=(old.extensions||[]).map(x=>({...x}));
 const projectIds=[...new Set((input.projectIds||[input.projectId]).filter(Boolean).map(v=>plain(v,100)))];if(projectIds.length>30||projectIds.some(v=>!v))throw Error('关联项目不正确');const profileId=old.id||id(),template=(old.template||input.template)==='claude'?'claude':'general';let fingerprintInput=input.fingerprint||old.fingerprint;if(!old.id&&fingerprintInput?.mode==='kernel'&&!fingerprintInput.version&&!fingerprintInput.native?.virtualHardware)fingerprintInput=require('./virtual-hardware.cjs').generateVirtualFingerprint(fingerprintInput);const fingerprint=require('./fingerprint.cjs').fingerprintConfig(fingerprintInput,profileId);require('./profile-template-policy.cjs').assertClaudeProfile({template,fingerprint,proxyId:input.proxyId,proxy,route:input.route});
 if(old.id&&((old.fingerprint?.mode==='privacy')!==(fingerprint.mode==='privacy')))throw Error('已有环境不能更换浏览器内核；旧内核已移除，原登录和钱包数据继续保留');
 if(old.id&&((old.fingerprint?.mode==='kernel')!==(fingerprint.mode==='kernel')))throw Error('原生指纹内核请使用新环境，不能更换已有环境的内核或数据');
 return {id:profileId,browserMode:require('./browser-mode.cjs').browserMode(input.browserMode??old.browserMode),fingerprint,defaultWallets:template==='claude'?false:Object.hasOwn(input,'defaultWallets')?input.defaultWallets!==false:old.defaultWallets!==false,template,name,group:plain(input.group,80),notes:plain(input.notes,2000),color:['lavender','mint','blue','peach'].includes(input.color)?input.color:'lavender',locale,timezone,timezoneMode:'fixed',timezoneOrigin,width,height,userAgent,proxy,proxyId:input.proxyId?checkId(input.proxyId):'',proxyMode:input.proxyMode==='direct'?'direct':'system',routeName:plain(input.routeName,100),webrtc:template==='claude'?'proxy-only':input.webrtc==='default'?'default':'proxy-only',home:template==='claude'?require('./profile-template-policy.cjs').CLAUDE_HOME:webUrl(input.home||''),projectId:projectIds[0]||'',projectIds,projectName:plain(input.projectName,100),extensions,createdAt:old.createdAt||now(),updatedAt:now()};
}
function atomicJson(file,value){fs.mkdirSync(path.dirname(file),{recursive:true});const tmp=file+'.'+id()+'.tmp';fs.writeFileSync(tmp,JSON.stringify(value,null,2),{mode:0o600,flag:'wx'});fs.renameSync(tmp,file);}
class Vault{
 constructor(root,seal,unseal){this.root=path.resolve(root);this.file=path.join(root,'library.json');this.seal=seal;this.unseal=unseal;fs.mkdirSync(root,{recursive:true});this.data=fs.existsSync(this.file)?JSON.parse(fs.readFileSync(this.file,'utf8')):{version:1,profiles:[],backups:[],cloud:null};if(this.data.version!==1)throw Error('数据版本暂不支持');}
 persist(candidate=this.data){atomicJson(this.file,candidate);}
 commit(candidate){this.persist(candidate);this.data=candidate;}
 folder(profileId){return path.join(this.root,'profiles',checkId(profileId));}
 get(profileId){const p=this.data.profiles.find(x=>x.id===checkId(profileId));if(!p)throw Error('环境不存在');const result=structuredClone(p);result.timezone=require('./timezone-policy.cjs').savedTimezone(p);result.timezoneMode='fixed';result.browserMode=require('./browser-mode.cjs').browserMode(p.browserMode);result.fingerprint=require('./fingerprint.cjs').fingerprintConfig(p.fingerprint,p.id);result.projectIds=p.projectIds||[p.projectId].filter(Boolean);const secrets=p.secrets?this.unseal(p.secrets):{};result.proxy={...result.proxy,...(secrets.proxy||{})};const selected=(this.data.proxies||[]).find(n=>n.id===p.proxyId);result.route=selected?{name:selected.name,uri:this.unseal(selected.secret)}:secrets.route||null;delete result.secrets;return result;}
 list(){return this.data.profiles.map(p=>{const r=structuredClone(p);r.timezone=require('./timezone-policy.cjs').savedTimezone(p);r.timezoneMode='fixed';r.browserMode=require('./browser-mode.cjs').browserMode(p.browserMode);r.fingerprint=require('./fingerprint.cjs').fingerprintConfig(p.fingerprint,p.id);r.projectIds=p.projectIds||[p.projectId].filter(Boolean);delete r.secrets;const s=p.secrets?this.unseal(p.secrets):{};r.proxy={server:r.proxy?.server||'',hasCredentials:!!(s.proxy?.username||s.proxy?.password)};return r;});}
 save(input){const old=input.id?this.get(input.id):{};if(!old.id&&input.fingerprint?.mode==='privacy')throw Error('Brave 模式已移除，请使用 Chrome 兼容或 SATLOOT 指纹保护');const nextProxy=input.proxy||{};const sameProxy=nextProxy.server===old.proxy?.server;const proxy={...nextProxy,username:nextProxy.username|| (sameProxy?old.proxy?.username:'')||'',password:nextProxy.password|| (sameProxy?old.proxy?.password:'')||''};const p=normalizeProfile({...input,proxy},old);const confirmed=require('./timezone-policy.cjs').authorizeTimezoneChange(this,old,p,input.timezoneConfirmationToken);let route=null;if(p.proxyId){const selected=(this.data.proxies||[]).find(n=>n.id===p.proxyId);if(selected)route={name:selected.name,uri:this.unseal(selected.secret)};else if(p.proxyId===old.proxyId&&old.route)route=old.route;else throw Error('所选线路不存在');}else if(input.route&&!Object.hasOwn(input,'proxyId'))route=input.route;p.routeName=route?.name||'';const stored=structuredClone(p);stored.secrets=this.seal({proxy:{username:p.proxy.username,password:p.proxy.password},route});stored.proxy={server:p.proxy.server};const profiles=this.data.profiles.slice(),i=profiles.findIndex(x=>x.id===p.id);if(i<0)profiles.push(stored);else profiles[i]=stored;this.commit({...this.data,profiles});confirmed();return {...p,route};}
 addImported(profile){const clean=normalizeProfile(profile);if(profile.route){require('./proxy.cjs').parseShareURI(profile.route.uri);clean.route=profile.route;clean.routeName=plain(profile.route.name,100);}clean.extensions=(profile.extensions||[]).map(e=>({id:checkId(e.id),chromeId:/^[a-p]{32}$/.test(e.chromeId||'')?e.chromeId:'',name:plain(e.name,120),version:plain(e.version,50),entry:plain(e.entry,200),provider:['metamask','binance','unisat'].includes(e.provider)?e.provider:'custom',enabled:false}));return this.addRaw(clean);}
 addRaw(profile){const p=structuredClone(profile);p.timezone=require('./timezone-policy.cjs').savedTimezone(p);p.timezoneMode='fixed';const stored=structuredClone(p);stored.secrets=this.seal({proxy:{username:p.proxy.username,password:p.proxy.password},route:p.route||null});delete stored.route;stored.proxy={server:p.proxy.server};this.commit({...this.data,profiles:[...this.data.profiles,stored]});return p;}
 updateExtensions(profileId,extensions){const i=this.data.profiles.findIndex(p=>p.id===checkId(profileId));if(i<0)throw Error('环境不存在');const profiles=this.data.profiles.slice();profiles[i]={...profiles[i],extensions:structuredClone(extensions),updatedAt:now()};this.commit({...this.data,profiles});}
 archive(profileId){
  checkId(profileId);const stored=this.data.profiles.find(p=>p.id===profileId);if(!stored)throw Error('环境不存在');
  const source=this.folder(profileId),target=path.join(this.root,'archived',profileId+'-'+Date.now()),profiles=this.data.profiles,archives=this.data.archives;
  fs.mkdirSync(path.dirname(target),{recursive:true});let moved=false;
  try{
   if(fs.existsSync(source)){fs.renameSync(source,target);moved=true;}
   // Preserve the stored (already sealed) metadata too. Never serialize get(),
   // which expands proxy credentials for runtime use.
   this.data.archives=[...(archives||[]),{profile:structuredClone(stored),directory:path.basename(target),archivedAt:now()}];
   this.data.profiles=profiles.filter(p=>p.id!==profileId);this.persist();
  }catch(error){
   this.data.profiles=profiles;if(archives===undefined)delete this.data.archives;else this.data.archives=archives;
   if(moved)try{fs.renameSync(target,source);}catch{throw Error('归档未完成，原数据仍保存在本机归档目录，请检查目录权限后恢复');}
   throw error;
  }
  return stored.name;
 }
}
function key(password,salt){if(typeof password!=='string'||password.length<12||password.length>1024)throw Error('备份密码至少 12 位，最多 1024 位');return crypto.scryptSync(password,salt,32,{N:32768,r:8,p:1,maxmem:64*1024*1024});}
function encryptPackage(payload,password){const raw=Buffer.from(JSON.stringify(payload));if(raw.length>MAX_PACKAGE)throw Error('备份数据过大，请先清理环境缓存或拆分环境');const salt=crypto.randomBytes(16),iv=crypto.randomBytes(12),k=key(password,salt);try{const cipher=crypto.createCipheriv('aes-256-gcm',k,iv);const data=Buffer.concat([cipher.update(zlib.gzipSync(raw)),cipher.final()]);return Buffer.concat([MAGIC,salt,iv,cipher.getAuthTag(),data]);}finally{k.fill(0);raw.fill(0);}}
function validateEntryName(name){if(typeof name!=='string'||!name||name.length>1024||name.includes('\\')||name.startsWith('/')||name.includes(':')||name.includes('\0')||name.split('/').some(p=>!p||p==='.'||p==='..'||/[. ]$/.test(p)||/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(p)))throw Error('备份含有不安全的文件路径');return name;}
function decryptPackage(buffer,password){if(buffer.length>MAX_PACKAGE||buffer.length<MAGIC.length+45||!buffer.subarray(0,MAGIC.length).equals(MAGIC))throw Error('这不是有效的 SATLOOT 加密备份');let raw;const offset=MAGIC.length,k=key(password,buffer.subarray(offset,offset+16));try{const dec=crypto.createDecipheriv('aes-256-gcm',k,buffer.subarray(offset+16,offset+28));dec.setAuthTag(buffer.subarray(offset+28,offset+44));raw=Buffer.concat([dec.update(buffer.subarray(offset+44)),dec.final()]);raw=zlib.gunzipSync(raw,{maxOutputLength:MAX_PACKAGE});}catch{throw Error('密码不正确，或备份已损坏；原环境未被修改');}finally{k.fill(0);}
 const payload=JSON.parse(raw.toString('utf8'));raw.fill(0);
 if(payload.format!=='satloot-browser'||payload.version!==1||!Array.isArray(payload.files)||payload.files.length>40000||!Array.isArray(payload.cookies)||payload.cookies.length>50000)throw Error('备份结构不受支持');
 normalizeProfile(payload.profile);for(const c of payload.cookies)cookieForImport(c);if(payload.automationSecrets){if(typeof payload.automationSecrets!=='object'||Array.isArray(payload.automationSecrets)||Object.keys(payload.automationSecrets).length>200)throw Error('凭据结构不正确');for(const [name,value]of Object.entries(payload.automationSecrets))if(!/^[a-zA-Z0-9_-]{1,80}$/.test(name)||typeof value!=='string'||value.length>10000)throw Error('备份凭据不正确');}let total=0;const names=new Set();for(const entry of payload.files){validateEntryName(entry.name);if(names.has(entry.name.toLowerCase()))throw Error('备份存在重复文件');names.add(entry.name.toLowerCase());if(typeof entry.data!=='string'||entry.data.length>MAX_PACKAGE)throw Error('备份文件异常');const bytes=Buffer.from(entry.data,'base64');if(crypto.createHash('sha256').update(bytes).digest('hex')!==entry.sha256)throw Error('备份文件校验失败');total+=bytes.length;if(total>MAX_RAW)throw Error('备份内容超过 256 MB 上限');}
 return payload;
}
const ignored=new Set(['Cache','Code Cache','GPUCache','DawnGraphiteCache','DawnWebGPUCache','ShaderCache','GrShaderCache','Crashpad','BrowserMetrics','blob_storage','Downloads']);
function collectFiles(root){const result=[];let total=0;function visit(dir,relative=''){if(!fs.existsSync(dir))return;for(const item of fs.readdirSync(dir,{withFileTypes:true})){if(ignored.has(item.name)||/^(Singleton|LOCK$|lockfile$)/i.test(item.name)||['DevToolsActivePort','.pending-cookies.enc','.portable-cookies.enc','.ai-tasks.enc','.ai-tasks.enc.next','.ai-index.json'].includes(item.name))continue;const rel=relative?relative+'/'+item.name:item.name;validateEntryName(rel);const full=path.join(dir,item.name);const st=fs.lstatSync(full);if(st.isSymbolicLink()||st.nlink>1&&!st.isDirectory())throw Error('环境含有链接文件，无法安全备份');if(st.isDirectory())visit(full,rel);else if(st.isFile()){
  if(/(^|\/)Cookies(-journal|-wal|-shm)?$/.test(rel))continue;
  total+=st.size;if(total>MAX_RAW||result.length>=40000)throw Error('环境数据超过 256 MB 上限；缓存已自动排除');const bytes=fs.readFileSync(full);result.push({name:rel,data:bytes.toString('base64'),sha256:crypto.createHash('sha256').update(bytes).digest('hex')});
 }}}visit(root);return result;}
function restoreFiles(root,entries){if(fs.existsSync(root))throw Error('恢复目标已经存在');fs.mkdirSync(root,{recursive:true});for(const entry of entries){validateEntryName(entry.name);const dest=path.resolve(root,...entry.name.split('/'));if(!dest.startsWith(path.resolve(root)+path.sep))throw Error('恢复路径越界');fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,Buffer.from(entry.data,'base64'),{mode:0o600,flag:'wx'});}}
function cookieForImport(c){if(!c||typeof c.name!=='string'||typeof c.value!=='string'||typeof c.domain!=='string'||!c.domain||c.domain.includes('/')||/[\s:@]/.test(c.domain)||!['unspecified','no_restriction','lax','strict',undefined].includes(c.sameSite))throw Error('Cookie 数据不正确');const host=c.domain.replace(/^\./,'');const cookie={url:`${c.secure?'https':'http'}://${host}${c.path||'/'}`,name:c.name,value:c.value,path:c.path||'/',secure:!!c.secure,httpOnly:!!c.httpOnly,sameSite:c.sameSite||'unspecified'};if(!c.hostOnly)cookie.domain=c.domain;if(c.expirationDate&&c.expirationDate>Date.now()/1000)cookie.expirationDate=c.expirationDate;else if(c.expirationDate)return null;return cookie;}
module.exports={workspaceUrl,Vault,normalizeProfile,webUrl,checkId,plain,id,now,atomicJson,encryptPackage,decryptPackage,collectFiles,restoreFiles,cookieForImport,validateEntryName,MAX_RAW,MAX_PACKAGE,MAGIC};
