'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {Vault}=require('../app/core.cjs');
const {previewTimezoneChange}=require('../app/timezone-policy.cjs');

function fixture(){
 const root=path.resolve(__dirname,'../evidence/test-data/timezone-policy-'+crypto.randomUUID());
 fs.mkdirSync(root,{recursive:true});fs.writeFileSync(path.join(root,'.satloot-test'),'Synthetic timezone metadata; no browser profile or credentials');
 return new Vault(root,JSON.stringify,JSON.parse);
}
function snapshot(vault){return {data:structuredClone(vault.data),disk:fs.readFileSync(vault.file,'utf8')};}
function unchanged(vault,before){assert.deepEqual(vault.data,before.data);assert.equal(fs.readFileSync(vault.file,'utf8'),before.disk);}
function change(vault,profile,timezone,token){return vault.save({...vault.get(profile.id),timezone,timezoneConfirmationToken:token});}

test('existing timezone changes require a token bound to profile and exact from/to; refusal writes nothing',()=>{
 const v=fixture(),a=v.save({name:'Synthetic A',timezone:'Asia/Tokyo'}),b=v.save({name:'Synthetic B',timezone:'Asia/Tokyo'});
 const preview=previewTimezoneChange(v,{id:a.id,timezone:'America/New_York'});
 assert.equal(preview.required,true);assert.equal(preview.from,'Asia/Tokyo');assert.equal(preview.to,'America/New_York');
 const before=snapshot(v);
 for(const attempt of [()=>change(v,a,'America/New_York'),()=>change(v,a,'America/New_York','forged'),
  ()=>change(v,a,'Europe/London',preview.token),()=>change(v,b,'America/New_York',preview.token)]){
  assert.throws(attempt,{code:'TIMEZONE_CONFIRMATION_REQUIRED'});unchanged(v,before);
 }
 const changed=change(v,a,'America/New_York',preview.token);
 assert.equal(changed.timezone,'America/New_York');assert.equal(changed.timezoneMode,'fixed');assert.equal(changed.timezoneOrigin,'manual');
 assert.equal(v.get(b.id).timezone,'Asia/Tokyo');
});

test('confirmation is single use, invalidated by intervening configuration, and not persisted across restart',()=>{
 const v=fixture(),p=v.save({name:'Synthetic',timezone:'Asia/Tokyo'});
 const original=previewTimezoneChange(v,{id:p.id,timezone:'America/New_York'});
 change(v,p,'America/New_York',original.token);
 const reverse=previewTimezoneChange(v,{id:p.id,timezone:'Asia/Tokyo'});change(v,p,'Asia/Tokyo',reverse.token);
 assert.throws(()=>change(v,p,'America/New_York',original.token),{code:'TIMEZONE_CONFIRMATION_REQUIRED'});
 const stale=previewTimezoneChange(v,{id:p.id,timezone:'America/New_York'});
 v.save({...v.get(p.id),name:'Synthetic renamed'});
 assert.throws(()=>change(v,p,'America/New_York',stale.token),{code:'TIMEZONE_CONFIRMATION_REQUIRED'});
 const pending=previewTimezoneChange(v,{id:p.id,timezone:'America/New_York'}),disk=fs.readFileSync(v.file,'utf8');
 assert(!disk.includes(pending.token));
 const restored=new Vault(v.root,JSON.stringify,JSON.parse);
 assert.throws(()=>change(restored,p,'America/New_York',pending.token),{code:'TIMEZONE_CONFIRMATION_REQUIRED'});
});

test('an expired confirmation fails without changing memory or disk',t=>{
 const v=fixture(),p=v.save({name:'Synthetic',timezone:'Asia/Tokyo'}),clock=Date.now();
 t.mock.method(Date,'now',()=>clock);
 const preview=previewTimezoneChange(v,{id:p.id,timezone:'Europe/London'}),before=snapshot(v);
 Date.now.mock.mockImplementation(()=>clock+300001);
 assert.throws(()=>change(v,p,'Europe/London',preview.token),{code:'TIMEZONE_CONFIRMATION_REQUIRED'});unchanged(v,before);
});

test('failed persistence leaves configuration intact and the uncommitted confirmation remains retryable',()=>{
 const v=fixture(),p=v.save({name:'Synthetic',timezone:'Asia/Tokyo'});
 const preview=previewTimezoneChange(v,{id:p.id,timezone:'Europe/London'}),before=snapshot(v),persist=v.persist;
 v.persist=()=>{throw Object.assign(Error('Synthetic persistence failure'),{code:'EACCES'});};
 assert.throws(()=>change(v,p,'Europe/London',preview.token),{code:'EACCES'});unchanged(v,before);
 v.persist=persist;assert.equal(change(v,p,'Europe/London',preview.token).timezone,'Europe/London');
});

test('omitting timezone or saving a legacy proxy mode preserves the existing configured zone',()=>{
 const v=fixture(),p=v.save({name:'Synthetic',timezone:'America/New_York'});
 // Old records can still say proxy; reading and editing them must pin their
 // already configured timezone, not the host zone or an old runtime cache.
 v.data.profiles[0].timezoneMode='proxy';v.persist();
 const partial=v.save({id:p.id,name:'Synthetic renamed',timezoneMode:'proxy'});
 assert.equal(partial.timezone,'America/New_York');assert.equal(partial.timezoneMode,'fixed');
 assert.deepEqual(previewTimezoneChange(v,{id:p.id,timezone:'America/New_York'}),{required:false,from:'America/New_York',to:'America/New_York'});
 const imported=v.addImported({...v.get(p.id),name:'Synthetic imported',timezoneMode:'proxy'});
 assert.notEqual(imported.id,p.id);assert.equal(imported.timezone,'America/New_York');assert.equal(imported.timezoneMode,'fixed');
});
