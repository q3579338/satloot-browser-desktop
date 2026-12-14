const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {createNativeTransport}=require('./native-transport.cjs');
function nativeHost(){
 if(process.platform!=='win32'||process.arch!=='x64')throw Error('原生内嵌目前支持 Windows x64');
 const root=path.join(__dirname,'native','manual'),manifest=JSON.parse(fs.readFileSync(path.join(root,'manifest.json'),'utf8'));
 for(const name of ['native-window-host.exe','window-guard.dll'])if(crypto.createHash('sha256').update(fs.readFileSync(path.join(root,name))).digest('hex')!==manifest.files[name])throw Error('原生窗口组件校验失败');
 return path.join(root,'native-window-host.exe');
}
function createNativeClient({parent=process.env.SATLOOT_NATIVE_UI_PARENT,pid=process.env.SATLOOT_NATIVE_UI_PID,shared=false}={}){
 if(!/^\d+$/.test(parent||'')||!/^\d+$/.test(pid||''))throw Error('SATLOOT 原生宿主尚未就绪');
 const name='satloot-native-'+crypto.randomBytes(16).toString('hex'),token=crypto.randomBytes(32).toString('hex');
 const transport=createNativeTransport({name,token}),request=transport.request;
 return {env:{...process.env,SATLOOT_NATIVE_MANUAL:'1',SATLOOT_NATIVE_SHARED:shared?'1':'0',SATLOOT_NATIVE_UI_PARENT:String(parent),SATLOOT_NATIVE_UI_PID:String(pid),SATLOOT_NATIVE_PIPE:name,SATLOOT_NATIVE_TOKEN:token},
  request,close:transport.close,layout:({visible,bounds={}})=>request('layout',{visible,...bounds}),hide:()=>request('hide'),
  ready:async({requireWindow=false,isStopped=()=>false}={})=>{const end=Date.now()+12000;let last;while(Date.now()<end){if(isStopped())throw Error('原生浏览器已退出');try{const result=await request('status');if(result.guardReady&&(!requireWindow||result.browserWindowReady))return result;}catch(e){last=e;}await new Promise(r=>setTimeout(r,80));}throw Error(requireWindow?'原生浏览器窗口未能打开，请重试；环境数据保留':'原生窗口保护未就绪，已停止打开网页',{cause:last});}
 };
}
module.exports={nativeHost,createNativeClient};
