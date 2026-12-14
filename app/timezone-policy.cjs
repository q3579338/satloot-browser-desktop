'use strict';
const crypto=require('node:crypto');
const pending=new WeakMap();
function canonicalTimezone(value){
 if(typeof value!=='string'||!value.trim()||value.length>80)throw Error('请填写有效的 IANA 时区，例如 Asia/Tokyo');
 try{return new Intl.DateTimeFormat('en',{timeZone:value.trim()}).resolvedOptions().timeZone;}catch{throw Error('时区不正确，请填写例如 Asia/Tokyo 的 IANA 时区');}
}
function savedTimezone(profile){return canonicalTimezone(profile?.timezone??'Asia/Shanghai');}
function records(vault){if(!pending.has(vault))pending.set(vault,new Map());const map=pending.get(vault);for(const [key,row] of map)if(row.expiresAt<=Date.now())map.delete(key);return map;}
function revision(vault,id){const record=vault.data.profiles.find(p=>p.id===id);if(!record)throw Error('环境不存在');return crypto.createHash('sha256').update(JSON.stringify(record)).digest('hex');}
function previewTimezoneChange(vault,{id,timezone}){
 const current=vault.get(id),from=savedTimezone(current),to=canonicalTimezone(timezone);
 if(from===to)return {required:false,from,to};
 const map=records(vault);if(map.size>=100)throw Error('待确认的修改过多，请稍后重试');
 const token=crypto.randomUUID();map.set(token,{id,from,to,revision:revision(vault,id),expiresAt:Date.now()+300000});
 return {required:true,from,to,token};
}
function authorizeTimezoneChange(vault,previous,next,token){
 if(!previous?.id||savedTimezone(previous)===savedTimezone(next))return ()=>{};
 const map=records(vault),row=typeof token==='string'?map.get(token):null;
 if(!row||row.id!==previous.id||row.from!==savedTimezone(previous)||row.to!==savedTimezone(next)||row.revision!==revision(vault,previous.id)){
  const error=Error('时区变更尚未确认或确认已失效，请重新核对原时区和新时区后确认保存');error.code='TIMEZONE_CONFIRMATION_REQUIRED';throw error;
 }
 return ()=>map.delete(token);
}
module.exports={canonicalTimezone,savedTimezone,previewTimezoneChange,authorizeTimezoneChange};
