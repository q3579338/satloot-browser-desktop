'use strict';
// Local owner maintenance interface. Deliberately absent from browser/MCP tools
// and from the general manager dispatcher; use only with explicit owner intent.
const fs=require('node:fs'),path=require('node:path');
const {createLocalCrypto}=require('../app/local-crypto.cjs');
const {createProjectSignatureTrust}=require('../app/project-signature-trust.cjs');
async function main(){
 const args=process.argv.slice(2),allowed=['--app-root','--project','--get','--enable','--disable','--owner-authorized'];
 for(let i=0;i<args.length;i++){if(!allowed.includes(args[i]))throw Error('参数未识别');if(['--app-root','--project'].includes(args[i]))i++;}
 const rootArg=args.indexOf('--app-root'),projectArg=args.indexOf('--project');
 if(rootArg<0||projectArg<0||!args[rootArg+1]||!args[projectArg+1]||!path.isAbsolute(args[rootArg+1]))throw Error('需要程序绝对路径和项目编号');
 const appRoot=path.resolve(args[rootArg+1]),dataRoot=path.join(appRoot,'data');
 const modes=['--get','--enable','--disable'].filter(flag=>args.includes(flag));if(modes.length!==1)throw Error('请选择一项操作');
 const pkg=JSON.parse(fs.readFileSync(path.join(appRoot,'resources/app/package.json'),'utf8'));
 if(pkg.name!=='satloot-browser'||!fs.existsSync(path.join(dataRoot,'.master-key.dpapi')))throw Error('不是已初始化的 SATLOOT 安装');
 if(modes[0]!=='--get'&&!args.includes('--owner-authorized'))throw Error('修改需要本机所有者的明确授权');
 const local=createLocalCrypto(dataRoot);
 try{const store=createProjectSignatureTrust({root:dataRoot,seal:local.seal,unseal:local.unseal});
  const id=args[projectArg+1];const setting=modes[0]==='--get'?store.get(id):await store.set({projectId:id,trusted:modes[0]==='--enable',source:'explicit-owner-command'});
  console.log(JSON.stringify({version:pkg.version,setting,profileDataRead:false,profileDataWritten:false}));
 }finally{local.destroy();}
}
main().catch(error=>{console.error(JSON.stringify({ok:false,code:error.code||'LOCAL_SETTING_FAILED',reason:error.message}));process.exitCode=1;});
