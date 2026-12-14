'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs'),vm=require('node:vm');
const {createRequire}=require('node:module');
const {toolLaunch}=require('../app/tool-launch.cjs');
const root=path.resolve(__dirname,'..');

test('only exact owned CLI entries bypass the GUI, in packaged and development argv',()=>{
 for(const name of ['mcp-server.cjs','task-mcp-server.cjs','browserctl.cjs']){
  const file=path.join(root,'scripts',name);
  for(const argv of [['exe',file,'--owner'],['electron',root,file,'--owner']]){
   const result=toolLaunch(argv,root);assert.equal(result.file,file);assert.deepEqual(result.args,['--owner']);
   assert.equal(result.once,name==='browserctl.cjs');
  }
 }
 for(const argv of [['exe'],['exe','--background'],['exe','--profile','synthetic'],['electron',root]])assert.equal(toolLaunch(argv,root),null);
 assert.throws(()=>toolLaunch(['exe',path.join(root,'untrusted','mcp-server.cjs')],root),{code:'INVALID_TOOL_ENTRY'});
});

test('a host missing the Node environment dispatches stdio without manager, profile, lock or window initialization',async()=>{
 const file=path.join(root,'app/main.cjs'),localRequire=createRequire(file);
 for(const name of ['mcp-server.cjs','task-mcp-server.cjs','browserctl.cjs']){
  const entry=path.join(root,'scripts',name),calls=[];
  const process={execPath:'exe',argv:['exe',entry,'--owner'],env:{},stderr:{write:()=>assert.fail('Unexpected error')},exitCode:0};
  const require=name=>{
   if(name==='./tool-launch.cjs'||name==='node:path')return localRequire(name);
   if(name==='node:child_process')return{spawn:(exe,args,options)=>{
    assert.equal(exe,'exe');assert.deepEqual(Array.from(args),[entry,'--owner']);
    assert.equal(options.env.ELECTRON_RUN_AS_NODE,'1');assert.equal(options.windowsHide,true);assert.equal(options.stdio,'inherit');
    calls.push('tool-only');const child=new(require('node:events').EventEmitter)();setImmediate(()=>child.emit('exit',0));return child;
   }};
   if(name==='node:events')return localRequire(name);
   if(name==='electron')return{app:{exit:code=>calls.push(['exit',code])}};
   assert.fail('GUI dependency loaded: '+name);
  };
  vm.runInNewContext(fs.readFileSync(file,'utf8'),{require,process,__dirname:path.dirname(file),module:{exports:{}}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls,['tool-only',['exit',0]]);
 }
});

test('missing and stale endpoints in connection-ready never spawn or inspect profile data',async()=>{
 const file=path.join(root,'scripts/browserctl.cjs'),localRequire=createRequire(file);
 for(const stale of [false,true]){
  let spawned=0;const fakeFs={existsSync:()=>false,readFileSync:name=>{
   assert(name.endsWith('control-endpoint.json'));if(!stale)throw Error('missing');return JSON.stringify({pipe:'synthetic'});
  }};
  const require=name=>{
   if(name==='node:fs')return fakeFs;
   if(name==='node:child_process')return{spawn:()=>spawned++};
   if(name==='node:net')return{createConnection:()=>{throw Error('stale');}};
   return localRequire(name);
  };
  const module={exports:{}};
  vm.runInNewContext(fs.readFileSync(file,'utf8'),{require,module,__dirname:path.dirname(file),process:{env:{},argv:['node',file,'connection-ready','--owner']},performance,console,Buffer,setTimeout});
  await assert.rejects(module.exports.main(),{code:'MANAGER_NOT_RUNNING'});assert.equal(spawned,0);
 }
});
