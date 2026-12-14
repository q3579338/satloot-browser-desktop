const {MAX_PACKAGE,MAGIC,checkId}=require('./core.cjs');
function endpoint(value,testing=false){let u;try{u=new URL(value);}catch{throw Error('云端地址不正确');}const loopback=['127.0.0.1','localhost','[::1]'].includes(u.hostname);if(u.username||u.password||u.search||u.hash||u.protocol!=='https:'&&!(testing&&loopback&&u.protocol==='http:'))throw Error('云端备份必须使用 HTTPS，令牌单独填写');return u.href.replace(/\/$/,'');}
async function readBounded(response){let size=0;const buffers=[];for await(const chunk of response.body){size+=chunk.length;if(size>MAX_PACKAGE)throw Error('远程备份超过允许大小');buffers.push(Buffer.from(chunk));}return Buffer.concat(buffers);}
class CloudClient{
 constructor(config,testing=false){this.base=endpoint(config.url,testing);this.token=String(config.token||'');if(this.token.length<32||this.token.length>4096||/[\r\n]/.test(this.token))throw Error('云端令牌至少 32 位');}
 async request(route,options={}){const r=await fetch(this.base+route,{...options,headers:{Authorization:'Bearer '+this.token,...options.headers},redirect:'error',signal:AbortSignal.timeout(120000)});if(!r.ok){if(r.status===401)throw Error('云端认证失败，请检查令牌');throw Error('云端请求失败（'+r.status+'）');}return r;}
 async health(){return (await this.request('/v1/health')).json();}
 async list(){const r=await this.request('/v1/backups');const bytes=await readBounded(r);if(bytes.length>1024*1024)throw Error('云端列表过大');const data=JSON.parse(bytes);if(!Array.isArray(data.backups)||data.backups.length>10000)throw Error('云端列表不正确');return data.backups.map(b=>({id:checkId(b.id),size:Number(b.size),createdAt:String(b.createdAt).slice(0,40),sha256:String(b.sha256).slice(0,64)}));}
 async upload(id,bytes){checkId(id);if(bytes.length>MAX_PACKAGE||!bytes.subarray(0,MAGIC.length).equals(MAGIC))throw Error('只允许上传 SATLOOT 加密备份');return (await this.request('/v1/backups/'+id,{method:'PUT',headers:{'Content-Type':'application/octet-stream'},body:bytes})).json();}
 async download(id){const bytes=await readBounded(await this.request('/v1/backups/'+checkId(id)));if(!bytes.subarray(0,MAGIC.length).equals(MAGIC))throw Error('云端返回的不是加密备份');return bytes;}
}
module.exports={CloudClient,endpoint,readBounded};
