const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {normalize,plan,read,save}=require('../app/startup-settings.cjs');
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222',C='33333333-3333-4333-8333-333333333333',D='44444444-4444-4444-8444-444444444444';
const profiles=[{id:A,name:'主环境'},{id:B,name:'工作环境'},{id:C,name:'已归档',archivedAt:'2026-10-23'},{id:D,name:'已删除',status:'deleted'}];
function vault(settings){const result={data:{profiles:structuredClone(profiles)},writes:0,persist(){this.writes++;}};if(settings!==undefined)result.data.startupPreferences=settings;return result;}
test('no saved choice keeps manager startup and reading never persists or opens anything',()=>{
 const v=vault();assert.deepEqual(read(v),{mode:'manager',mainProfileId:'',profileIds:[]});assert.deepEqual(plan(profiles,read(v)),{profileIds:[],selectedId:null});assert.equal(v.writes,0);assert(!Object.hasOwn(v.data,'startupPreferences'));
});
test('choosing only a main environment defaults to main and returns detached settings',()=>{
 const v=vault(),value=save(v,{mainProfileId:B});assert.equal(value.mode,'main');assert.equal(v.writes,1);assert.deepEqual(plan(profiles,value),{profileIds:[B],selectedId:B});value.profileIds.push(A);assert.deepEqual(v.data.startupPreferences.profileIds,[]);
});
test('all follows library order and selects main only when it is included',()=>{
 assert.deepEqual(plan(profiles,{mode:'all',mainProfileId:B}),{profileIds:[A,B],selectedId:B});assert.deepEqual(plan(profiles,{mode:'all',mainProfileId:C}),{profileIds:[A,B],selectedId:A});assert.deepEqual(plan([],{mode:'all'}),{profileIds:[],selectedId:null});
});
test('selected order is preserved, duplicate and removed IDs are excluded, main is not added implicitly',()=>{
 const input={mode:'selected',mainProfileId:A,profileIds:[B,C,B,D]};assert.deepEqual(plan(profiles,input),{profileIds:[B],selectedId:B});assert.deepEqual(input.profileIds,[B,C,B,D]);assert.deepEqual(plan(profiles,{mode:'selected',mainProfileId:A,profileIds:[B,A]}),{profileIds:[B,A],selectedId:A});
});
test('removed main and corrupt saved settings fall back without writing or starting another environment',()=>{
 const v=vault({mode:'main',mainProfileId:C,profileIds:[A,C]});assert.deepEqual(read(v),{mode:'main',mainProfileId:'',profileIds:[A]});assert.deepEqual(plan(profiles,read(v)),{profileIds:[],selectedId:null});assert.equal(v.writes,0);
 assert.deepEqual(read(vault({mode:'unexpected',mainProfileId:A})),normalize());assert.deepEqual(plan(profiles,{mode:'all',profileIds:'invalid'}),{profileIds:[],selectedId:null});
});
test('save validates mode, required choices, IDs and current availability before persistence',()=>{
 const v=vault();for(const input of [{mode:'invalid'},{mode:'main'},{mode:'selected',profileIds:[]},{mode:'all',mainProfileId:C},{mode:'selected',profileIds:[D]},{mode:'all',profileIds:[123]},{mode:'manager',profileIds:'bad'},{mainProfileId:'../bad'}])assert.throws(()=>save(v,input));assert.equal(v.writes,0);assert(!Object.hasOwn(v.data,'startupPreferences'));assert.deepEqual(normalize({profileIds:[A,A,B]}).profileIds,[A,B]);
});
test('a persistence failure restores both absent and previous in-memory settings',()=>{
 for(const old of [undefined,{mode:'all',mainProfileId:B,profileIds:[A]}]){const v=vault(old);v.persist=()=>{throw Error('synthetic save failure');};assert.throws(()=>save(v,{mode:'main',mainProfileId:A}),/synthetic save failure/);assert.equal(Object.hasOwn(v.data,'startupPreferences'),old!==undefined);assert.strictEqual(v.data.startupPreferences,old);}
});
test('settings persist through the real Vault storage contract using only an isolated empty fixture',()=>{
 const {Vault}=require('../app/core.cjs'),folder=path.resolve(__dirname,'../evidence/test-data/startup-settings-'+crypto.randomUUID());fs.mkdirSync(folder,{recursive:true});fs.writeFileSync(path.join(folder,'.satloot-test'),'Startup preferences fixture only; no browser or account data.');
 const v=new Vault(folder,JSON.stringify,JSON.parse);v.data.profiles=structuredClone(profiles.slice(0,2));v.data.keep='unchanged';save(v,{mode:'selected',mainProfileId:B,profileIds:[A,B]});const reopened=new Vault(folder,JSON.stringify,JSON.parse);assert.deepEqual(read(reopened),{mode:'selected',mainProfileId:B,profileIds:[A,B]});assert.equal(reopened.data.keep,'unchanged');assert.deepEqual(reopened.data.profiles,profiles.slice(0,2));
});
