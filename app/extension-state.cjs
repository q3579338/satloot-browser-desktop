'use strict';
const {randomUUID}=require('node:crypto');

// enabled is a last observed value, not an instruction to Chrome. Only a
// local install/toggle action creates a one-shot request to change it.
function extensionRequest(extension){
 const request=extension?.stateRequest;
 return request&&typeof request.id==='string'&&typeof request.enabled==='boolean'&&typeof request.install==='boolean'?request:null;
}
function requestExtensionState(extension,enabled,{install=enabled}={}){
 return {...extension,enabled,stateRequest:{id:randomUUID(),enabled,install:install===true}};
}
function extensionObservations(rows){
 return rows.filter(({extension,current})=>{
  if(extension.internalFingerprint)return false;
  const request=extensionRequest(extension);
  return !request||current&&current.enabled===request.enabled||!current&&!request.enabled&&!request.install;
 }).map(({extension,current})=>({id:extension.id,enabled:current?.enabled===true,installed:!!current,requestId:extensionRequest(extension)?.id||null}));
}
function mergeExtensionObservations(extensions,observations){
 const byId=new Map(observations.filter(row=>typeof row?.enabled==='boolean'&&typeof row.installed==='boolean').map(row=>[row.id,row]));
 return extensions.map(extension=>{
  const row=byId.get(extension.id);
  if(!row||row.requestId!==(extensionRequest(extension)?.id||null))return extension;
  const next={...extension,enabled:row.enabled,installed:row.installed};
  delete next.stateRequest;
  return next;
 });
}
function syncProfileExtensions({folder,profile,onMessage=()=>{}}){
 const rows=require('./extension-preferences.cjs').configuredState(folder,profile.extensions||[]);
 const observations=extensionObservations(rows);
 const next=mergeExtensionObservations(profile.extensions||[],observations);
 if(JSON.stringify(next)!==JSON.stringify(profile.extensions||[])){
  profile.extensions=next;
  onMessage({type:'extension-state',extensions:observations});
 }
 return rows;
}
module.exports={extensionRequest,requestExtensionState,extensionObservations,mergeExtensionObservations,syncProfileExtensions};
