const test=require('node:test'),assert=require('node:assert/strict');
const {moveProfile}=require('../app/profile-order.cjs');
const fixture=()=>({data:{profiles:['a','b','c'].map(id=>({id,wallet:{retained:id}})),startupPreferences:{mode:'main',mainProfileId:'b'}},writes:0,persist(){this.writes++;this.saved=JSON.parse(JSON.stringify(this.data));}});
test('relative moves persist order without changing profiles or main environment',()=>{
 const vault=fixture(),b=vault.data.profiles[1];
 moveProfile(vault,{id:'b',targetId:'c',position:'after'});
 assert.deepEqual(vault.saved.profiles.map(p=>p.id),['a','c','b']);assert.equal(vault.data.profiles[2],b);assert.equal(vault.saved.startupPreferences.mainProfileId,'b');
 moveProfile(vault,{id:'b',position:'first'});assert.deepEqual(vault.saved.profiles.map(p=>p.id),['b','a','c']);
});
test('latest library additions survive an older view relative move',()=>{
 const vault=fixture();vault.data.profiles.push({id:'new'});moveProfile(vault,{id:'c',targetId:'a',position:'before'});
 assert.deepEqual(vault.saved.profiles.map(p=>p.id),['c','a','b','new']);
});
test('invalid and no-op requests do not write; failed persistence rolls back',()=>{
 const vault=fixture(),previous=vault.data.profiles;
 for(const input of [{id:'missing',position:'first'},{id:'a',targetId:'gone',position:'before'},{id:'a',position:'x'}])assert.throws(()=>moveProfile(vault,input));
 moveProfile(vault,{id:'a',position:'first'});moveProfile(vault,{id:'a',targetId:'b',position:'before'});moveProfile(vault,{id:'a',targetId:'a',position:'after'});assert.equal(vault.writes,0);
 vault.persist=()=>{throw Error('disk');};assert.throws(()=>moveProfile(vault,{id:'a',position:'last'}),/disk/);assert.equal(vault.data.profiles,previous);
});
