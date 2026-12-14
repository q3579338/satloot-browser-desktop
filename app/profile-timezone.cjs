'use strict';
const crypto=require('node:crypto');
const {savedTimezone}=require('./timezone-policy.cjs');
function manualTimezone(profile){
 const timezone=Intl.DateTimeFormat().resolvedOptions().timeZone,configuredTimezone=savedTimezone(profile);
 if(profile.fingerprint?.mode==='kernel')return {mode:'fixed',requestedMode:'fixed',status:'configured',timezone:configuredTimezone,configuredTimezone,configurationMatches:true,applied:true,reason:'NATIVE_KERNEL_FIXED_TIMEZONE'};
 return {mode:'system',requestedMode:'fixed',status:'system',timezone,configuredTimezone,configurationMatches:timezone===configuredTimezone,applied:true,reason:'MANUAL_NATIVE_SYSTEM_TIMEZONE'};
}
async function resolveSystemProxy(endpoint){
 // An in-memory Chromium session keeps Windows PAC and automatic detection.
 // Resolve the exact lookup URL; never flatten registry proxy rules or fall
 // back to DIRECT after a failed proxy connection.
 const {session}=require('electron');
 const network=session.fromPartition('satloot-timezone-'+crypto.randomUUID(),{cache:false});
 try{await network.setProxy({mode:'system'});return await network.resolveProxy(endpoint);}
 finally{await network.closeAllConnections().catch(()=>{});}
}
async function backgroundTimezone({profile}){
 // A launch, role change, archive restore or proxy switch must never re-detect
 // the timezone. Old .satloot-timezone.json caches are deliberately ignored.
 return {mode:'fixed',status:'configured',timezone:savedTimezone(profile),origin:profile.timezoneOrigin||'saved',applied:false,reason:null};
}
module.exports={manualTimezone,backgroundTimezone,resolveSystemProxy};
