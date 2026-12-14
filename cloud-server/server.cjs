// Deploy behind HTTPS. No browser profiles, cookies, passwords or encryption keys are stored here.
const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {MAGIC,MAX_PACKAGE,checkId}=require('../app/core.cjs');
function createBackupServer({root,token,maxTotalBytes=10*1024*1024*1024}){
 if(typeof token!=='string'||token.length<32)throw Error('BACKUP_TOKEN must contain at least 32 characters');fs.mkdirSync(root,{recursive:true});
 const expected=crypto.createHash('sha256').update('Bearer '+token).digest();let writing=false;
 const list=()=>fs.readdirSync(root).filter(x=>/^[a-f0-9-]{36}\.slb$/.test(x)).map(x=>{const st=fs.statSync(path.join(root,x));return {id:x.slice(0,-4),size:st.size,createdAt:st.mtime.toISOString(),sha256:crypto.createHash('sha256').update(fs.readFileSync(path.join(root,x))).digest('hex')};});
 return http.createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
  const send=(code,data)=>{res.writeHead(code,{'Content-Type':'application/json'});res.end(JSON.stringify(data));};
  const supplied=crypto.createHash('sha256').update(req.headers.authorization||'').digest();if(!crypto.timingSafeEqual(supplied,expected)){send(401,{error:'unauthorized'});req.resume();return;}
  let temp;
  try{
   if(req.method==='GET'&&req.url==='/v1/health'){send(200,{ok:true,format:'satloot-encrypted-backup',version:1});return;}
   if(req.method==='GET'&&req.url==='/v1/backups'){send(200,{backups:list()});return;}
   const m=req.url.match(/^\/v1\/backups\/([a-f0-9-]{36})$/);if(!m){send(404,{error:'not found'});return;}
   const id=checkId(m[1]),file=path.join(root,id+'.slb');
   if(req.method==='GET'){if(!fs.existsSync(file)){send(404,{error:'not found'});return;}res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':fs.statSync(file).size});fs.createReadStream(file).pipe(res);return;}
   if(req.method!=='PUT'){send(405,{error:'method not allowed'});return;}
   if(writing){send(409,{error:'another upload in progress'});req.resume();return;}
   if(fs.existsSync(file)){send(409,{error:'already exists'});req.resume();return;}
   if(Number(req.headers['content-length'])>MAX_PACKAGE){send(413,{error:'too large'});req.resume();return;}
   writing=true;temp=path.join(root,'.'+id+'.upload');const fd=fs.openSync(temp,'wx',0o600);let total=0,prefix=Buffer.alloc(0);
   try{for await(const c of req){total+=c.length;if(total>MAX_PACKAGE)throw Error('too large');if(prefix.length<MAGIC.length)prefix=Buffer.concat([prefix,c]).subarray(0,MAGIC.length);fs.writeSync(fd,c);}fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
   if(!prefix.equals(MAGIC))throw Error('encrypted backup required');if(list().reduce((n,x)=>n+x.size,0)+total>maxTotalBytes)throw Error('quota exceeded');fs.renameSync(temp,file);temp=null;send(201,{ok:true,id,size:total});
  }catch(e){if(!res.headersSent)send(e.message==='too large'?413:400,{error:e.message});}
  finally{if(temp&&fs.existsSync(temp))fs.unlinkSync(temp);if(req.method==='PUT'&&temp!==undefined)writing=false;}
 });
}
if(require.main===module){const token=process.env.BACKUP_TOKEN;if(!token)throw Error('Set BACKUP_TOKEN via the server environment');const server=createBackupServer({root:process.env.BACKUP_DIR||path.join(__dirname,'encrypted-data'),token});server.requestTimeout=120000;server.headersTimeout=15000;server.listen(Number(process.env.PORT||8842),'127.0.0.1',()=>console.log('SATLOOT encrypted backup service listening on loopback'));}
module.exports={createBackupServer};
