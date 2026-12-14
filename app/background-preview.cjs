'use strict';
const {isRecoveryPage}=require('./credential-origins.cjs');
async function backgroundPreview({page,evaluateDOM}){
 if(!page||page.isClosed())throw Error('该标签页已关闭，请刷新环境状态');
 const url=page.url();if(!/^(https?:|chrome-extension:)/.test(url))throw Error('此页面暂不提供后台预览');
 const guarded=`(${isRecoveryPage.toString()})()`;
 if(await evaluateDOM(guarded,page))throw Error('此页含密码恢复材料，预览已暂停；请在本机原生钱包查看');
 const mask=page.locator('input[type="password"],input[name*="pass" i],input[id*="pass" i],input[name*="secret" i],input[name*="token" i],input[name*="private" i],input[autocomplete*="password" i],textarea[name*="secret" i],textarea[name*="seed" i]');
 const data=await page.screenshot({type:'jpeg',quality:55,scale:'css',mask:[mask],timeout:5000});
 if(page.isClosed()||page.url()!==url||await evaluateDOM(guarded,page))throw Error('页面已变化或进入敏感界面，本次画面未显示，请刷新');
 if(data.length>3*1024*1024)throw Error('页面画面过大，请在本机查看');
 return {ok:true,pageId:page.__satlootPageId,url,at:new Date().toISOString(),image:'data:image/jpeg;base64,'+data.toString('base64'),readOnly:true};
}
module.exports={backgroundPreview};
