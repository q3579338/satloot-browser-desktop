'use strict';
const path=require('node:path'),{pathToFileURL}=require('node:url');
const {createMcpServer}=require('./mcp-server.cjs');
const TASK_TOOL_NAMES=new Set(['workspace_task','workspace_task_browser','workspace_task_report']);
const scopedTaskTools=tools=>tools.filter(tool=>TASK_TOOL_NAMES.has(tool.name));
function scopedTaskBridge(bridge,handoffId){
 if(!/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(handoffId||''))throw Error('任务绑定编号不正确');
 const original=bridge.handle.bind(bridge);
 bridge.handle=(name,args,owner)=>{
  if(!TASK_TOOL_NAMES.has(name)||args?.handoffId!==handoffId)throw Error('此工具连接只允许处理绑定的一个交接任务');
  return original(name,args,owner);
 };
 return bridge;
}
async function main(){
 const {WorkspaceTaskTools,workspaceTaskTools}=await import(pathToFileURL(path.resolve(__dirname,'../app/workspace-task-tools.mjs')));
 const connection=require('../app/codex-connection.cjs'),activity=connection.session(connection.dataRoot(),'grok');
 const {BrowserTools}=await import(pathToFileURL(path.resolve(__dirname,'../app/agent-tools.mjs')));
 const bootstrap=new BrowserTools(path.join(__dirname,'browserctl.cjs'));
 const lifetime=require('../app/agent-owner.cjs').createOwnerLifetimeClient({root:connection.dataRoot(),prepare:()=>bootstrap.invoke(['connection-ready'])});
 const taskBridge=scopedTaskBridge(new WorkspaceTaskTools(path.join(__dirname,'browserctl.cjs'),{lifetime}),process.env.SATLOOT_HANDOFF_ID);
 const bridge={invoke(){throw Error('任务连接不开放通用浏览器工具');},handle(){throw Error('任务连接不开放通用浏览器工具');},cancel:async()=>{}};
 const server=createMcpServer({input:process.stdin,output:process.stdout,bridge,taskBridge,schemas:[],workspaceTaskTools:scopedTaskTools(workspaceTaskTools),activity,closeLifetime:()=>lifetime.close(),version:require('../package.json').version});
 process.once('exit',()=>activity.close());server.reader.on('close',()=>server.close().finally(()=>process.exit()));
}
module.exports={scopedTaskBridge,scopedTaskTools,main};
if(require.main===module)main().catch(()=>{process.stderr.write('SATLOOT scoped task tools failed to start\n');process.exitCode=1;});
