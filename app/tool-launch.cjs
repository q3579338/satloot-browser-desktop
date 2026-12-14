'use strict';
const path=require('node:path');

// A stdio tool is not a manager launch, even if a host omits
// ELECTRON_RUN_AS_NODE. Match only our exact installed entry points.
function toolLaunch(argv,appRoot){
 const same=(a,b)=>path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase();
 let index=1;
 if(argv[index]&&same(argv[index],appRoot))index++;
 const entry=argv[index];
 if(!entry||! /\.(?:cjs|mjs|js)$/i.test(entry))return null;
 const allowed={'mcp-server.cjs':'main','task-mcp-server.cjs':'main','browserctl.cjs':'runCli'};
 for(const [name,method]of Object.entries(allowed)){
  const file=path.join(appRoot,'scripts',name);
  if(same(entry,file))return{file,method,args:argv.slice(index+1),once:method==='runCli'};
 }
 throw Object.assign(Error('工具启动路径无效；不会打开浏览器管理窗口'),{code:'INVALID_TOOL_ENTRY'});
}
module.exports={toolLaunch};
