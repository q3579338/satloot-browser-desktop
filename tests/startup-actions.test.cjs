const test=require('node:test'),assert=require('node:assert/strict');
const {menuTemplate,runStartup,shouldAutoStart}=require('../app/startup-actions.cjs');
const a='11111111-1111-4111-8111-111111111111',b='22222222-2222-4222-8222-222222222222';
const profiles=[{id:a},{id:b}];
test('right click assigns main and preserves an existing multiple selection',()=>{
 let saved;const current={mode:'selected',mainProfileId:a,profileIds:[a]};
 const menu=menuTemplate({profiles,current,profileId:b,save:value=>saved=value,openSettings:()=>{}});
 menu[0].click();assert.deepEqual(saved,{mode:'selected',mainProfileId:b,profileIds:[a,b]});
 assert.equal(current.mainProfileId,a);
});
test('removing the last startup entry returns to manager while retaining main marker',()=>{
 let saved;menuTemplate({profiles,current:{mode:'main',mainProfileId:a,profileIds:[]},profileId:a,save:v=>saved=v})[1].click();
 assert.deepEqual(saved,{mode:'manager',mainProfileId:a,profileIds:[]});
});
test('all mode starts main first and selects it only once',async()=>{
 const opened=[],selected=[];const result=await runStartup({profiles,current:{mode:'all',mainProfileId:b,profileIds:[]},open:async id=>opened.push(id),select:id=>selected.push(id)});
 assert.deepEqual(opened,[b,a]);assert.deepEqual(selected,[b]);assert.deepEqual(result.failed,[]);
});
test('startup failures remain visible and other selected environments still open',async()=>{
 const errors=[],selected=[];const result=await runStartup({profiles,current:{mode:'all',mainProfileId:b,profileIds:[]},open:async id=>{if(id===b)throw Error('unavailable');},select:id=>selected.push(id),onError:id=>errors.push(id)});
 assert.deepEqual(errors,[b]);assert.deepEqual(selected,[a]);assert.deepEqual(result.failed,[b]);
});
test('closing halts further automatic opens',async()=>{
 let closing=false;const opened=[];await runStartup({profiles,current:{mode:'all',mainProfileId:a,profileIds:[]},open:async id=>{opened.push(id);closing=true;},select:()=>assert.fail(),isClosing:()=>closing});assert.deepEqual(opened,[a]);
});
test('background, test, and explicit entry points never start configured browsers',()=>{
 assert.equal(shouldAutoStart({}),true);assert.equal(shouldAutoStart({qa:true}),false);assert.equal(shouldAutoStart({background:true}),false);
 for(const flag of ['--workspace','--open-environment','--request','--no-startup-environments']) assert.equal(shouldAutoStart({argv:[flag]}),false);
});
