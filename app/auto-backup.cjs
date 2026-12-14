const fs=require('node:fs'),path=require('node:path');
function createAutoBackup({vault,seal,unseal,children,busy,backup,emit,isClosing}){
 let queue=Promise.resolve();const pending=new Set();
 function status(){const s=vault.data.autoBackup||{};return {enabled:s.enabled===true,hasPassword:!!s.password,lastAt:s.lastAt||null,error:s.error||null};}
 function save(input){const old=vault.data.autoBackup||{};if(input.enabled&&!(input.password||old.password))throw Error('请先设置自动备份解密密码');if(input.password&&(typeof input.password!=='string'||input.password.length<12||input.password.length>1024))throw Error('备份密码需要 12–1024 位');vault.data.autoBackup={...old,enabled:input.enabled===true,...(input.password?{password:seal(input.password)}:{}),error:null};vault.persist();emit();return {ok:true};}
 function enqueue(id,{force=false}={}){const config=vault.data.autoBackup;if(!config?.enabled||pending.has(id)||children.has(id)||busy.has(id))return Promise.resolve();if(!force&&Date.now()-Date.parse(config.profiles?.[id]||0)<86400000)return Promise.resolve();pending.add(id);
  const task=queue.then(async()=>{if(children.has(id)||busy.has(id)||!vault.data.profiles.some(p=>p.id===id))return;try{const password=unseal(vault.data.autoBackup.password),entry=await backup(id,password,true);entry.automatic=true;const s=vault.data.autoBackup;s.lastAt=entry.createdAt;s.profiles??={};s.profiles[id]=entry.createdAt;s.error=null;const old=vault.data.backups.filter(b=>b.automatic&&b.profileId===id).slice(7);for(const b of old){const file=path.join(vault.root,'backups',b.id+'.slb');if(!/^[a-f0-9-]{36}$/.test(b.id))continue;if(fs.existsSync(file)&&!fs.lstatSync(file).isSymbolicLink())fs.unlinkSync(file);vault.data.backups=vault.data.backups.filter(x=>x.id!==b.id);}vault.persist();emit();}catch{safelyRecordError();}}).finally(()=>pending.delete(id));queue=task.catch(()=>{});return task;
 }
 function safelyRecordError(){vault.data.autoBackup.error='部分环境自动备份未完成，请到备份页检查环境大小、磁盘空间或重新备份。';vault.persist();emit();}
 const timer=setInterval(()=>{if(!isClosing())for(const p of vault.data.profiles)enqueue(p.id);},60000);timer.unref();
 return {status,save,enqueue,flush:()=>queue,close:()=>clearInterval(timer)};
}
module.exports={createAutoBackup};
