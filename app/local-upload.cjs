const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
function inside(parent,file){const rel=path.relative(parent,file);return rel===''||(!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel));}
// Copy only files explicitly selected in the local manager. No folder grants,
// browser profile traversal, background dialog, or uploaded-file auto-submit.
function importSelectedFiles({folder,dataRoot,paths}){
 if(!Array.isArray(paths)||!paths.length||paths.length>10)throw Error('每次请选择 1–10 个文件');
 const inbox=path.join(folder,'Transfers','Inbox');fs.mkdirSync(inbox,{recursive:true});
 const data=fs.realpathSync(dataRoot),realInbox=fs.realpathSync(inbox);let total=0;
 const selected=paths.map(source=>{
  const real=fs.realpathSync(source),stat=fs.statSync(real);
  if(!stat.isFile())throw Error('请选择文件，不能选择整个目录');
  if(inside(data,real)&&!inside(realInbox,real))throw Error('请勿将浏览器环境、钱包或凭据数据作为网页附件');
  total+=stat.size;if(total>100*1024*1024)throw Error('本次文件总大小超过 100 MiB');
  return {real,size:stat.size};
 });
 const result=[];
 try{for(const file of selected){
  const name=crypto.randomUUID().slice(0,8)+'-'+path.basename(file.real).replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').replace(/[. ]+$/g,'').slice(0,160);
  const target=path.join(realInbox,name);fs.copyFileSync(file.real,target,fs.constants.COPYFILE_EXCL);
  result.push({name,bytes:fs.statSync(target).size,path:target});
 }}catch(e){for(const file of result)try{fs.unlinkSync(file.path);}catch{}throw e;}
 return {ok:true,files:result,inbox,uploaded:false};
}
function createManualUploads({view,files,isBusy,onChange=()=>{}}){
 const pending=new Map();
 function rows(){return [...pending.values()].filter(r=>{const p=view.getPage(r.pageId);return p&&files.pending.get(r.pageId)===r.chooser&&view.epoch(p)===r.epoch;}).map(({chooser,epoch,...r})=>r);}
 function changed(){const live=new Set(rows().map(r=>r.id));for(const [pageId,r]of pending)if(!live.has(r.id))pending.delete(pageId);onChange(rows());}
 function opened(page,chooser){
  const pageId=view.id(page);pending.set(pageId,{id:crypto.randomUUID(),pageId,epoch:view.epoch(page),chooser,title:page.__satlootTitle||'当前网页',multiple:chooser.isMultiple()});changed();
 }
 async function select({requestId,names,cancel=false}){
  const row=[...pending.values()].find(r=>r.id===requestId),page=row&&view.getPage(row.pageId);
  if(!row||!page||view.epoch(page)!==row.epoch||files.pending.get(row.pageId)!==row.chooser)throw Error('文件选择已过期，请重新点击网页的上传按钮');
  if(isBusy(page))throw Error('这个页面正在被任务使用，请先释放任务');
  if(cancel){await row.chooser.setFiles([],{timeout:5000});files.pending.delete(row.pageId);pending.delete(row.pageId);changed();return {ok:true,canceled:true};}
  if(!row.multiple&&names?.length>1)throw Error('这个上传控件一次只能选择一个文件');
  const selected=files.filePaths(names);
  await row.chooser.setFiles(selected.map(f=>f.path),{timeout:5000});
  files.pending.delete(row.pageId);pending.delete(row.pageId);changed();
  return {ok:true,status:'attached',confirmed:false,names:selected.map(f=>f.name),message:'文件已交给网页；上传是否完成，以网页提示为准。'};
 }
 return {opened,changed,rows,select};
}
module.exports={importSelectedFiles,createManualUploads};
