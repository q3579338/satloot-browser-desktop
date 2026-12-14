'use strict';

// Metadata only, in the installed wallet's main world. Never traverse msg.data,
// typed message contents, vaults, passwords, cookies or recovery material.
async function walletPendingDiagnostic(options={}){
 const fail=(code,reason)=>({available:false,code,reason,hasPending:null,pendingCount:null});
 if(location.protocol!=='chrome-extension:'||location.host!==options.extensionId)return fail('WALLET_ORIGIN_CHANGED','钱包页面来源已变化');
 if(typeof window.stateHooks?.getCleanAppState!=='function')return fail('WALLET_STATE_UNSUPPORTED','此钱包版本没有可核实的待签状态接口');
 let clean;try{clean=await window.stateHooks.getCleanAppState();}catch{return fail('WALLET_STATE_UNAVAILABLE','钱包待签状态暂不可读');}
 if(location.protocol!=='chrome-extension:'||location.host!==options.extensionId)return fail('WALLET_ORIGIN_CHANGED','钱包页面来源已变化');
 const m=clean?.metamask;if(!m||typeof m!=='object')return fail('WALLET_STATE_UNSUPPORTED','钱包待签状态格式未识别');
 const scalar=v=>typeof v==='string'||typeof v==='number'?String(v):'';
 const safeOrigin=v=>{try{if(typeof v!=='string'||!/^https?:\/\//i.test(v))return null;let u;if(typeof URL==='function')u=new URL(v);else{u=document.createElement('a');u.href=v;}return ['https:','http:'].includes(u.protocol)&&!u.username&&!u.password?u.origin:null;}catch{return null;}};
 const network=id=>Object.values(m.networkConfigurationsByChainId||{}).find(n=>n.rpcEndpoints?.some(e=>e.networkClientId===id))?.chainId;
 const rows=new Map();let complete=true;
 const add=(id,kind,origin,chainId,from)=>{if(!id){complete=false;return;}rows.set(String(id),{requestId:String(id).slice(0,100),kind,origin:safeOrigin(origin),chainId:scalar(chainId)||null,from:/^0x[0-9a-f]{40}$/i.test(from||'')?from:null});};
 if(!Array.isArray(m.transactions))complete=false;
 else for(const r of m.transactions)if(r.status==='unapproved')add(r.id,'transaction',r.origin,r.chainId||network(r.networkClientId),r.txParams?.from);
 for(const [key,kind] of [['unapprovedPersonalMsgs','personal_sign'],['unapprovedTypedMessages','typed_sign']]){
  if(!m[key]||typeof m[key]!=='object'){complete=false;continue;}
  for(const r of Object.values(m[key])){const p=r.msgParams||{};add(r.id,kind,p.origin||r.origin,r.chainId||p.chainId||network(p.networkClientId||r.networkClientId),p.from);}
 }
 if(!m.pendingApprovals||typeof m.pendingApprovals!=='object')complete=false;
 else for(const r of Object.values(m.pendingApprovals))if(!rows.has(String(r.id))){const d=r.requestData||{};add(r.id,['wallet_requestPermissions','eth_requestAccounts'].includes(r.type)?'permissions':r.type==='wallet_switchEthereumChain'?'switch_chain':'unknown',r.origin||d.origin,d.chainId,null);}
 const count=rows.size,known=complete||count>0;
 return {available:true,code:count>1?'MULTIPLE_PENDING':count===1?'PENDING_REQUEST':complete?'NO_PENDING_REQUEST':'INCOMPLETE_WALLET_STATE',reason:count>1?'钱包有多个待处理请求，请逐个核对':count===1?'钱包确有待处理请求':complete?'钱包当前没有待处理请求':'钱包部分请求集合未提供，不能判断是否没有待签',locked:typeof m.isUnlocked==='boolean'?!m.isUnlocked:null,hasPending:count>0?true:complete?false:null,pendingCount:known?count:null,complete,requests:[...rows.values()].slice(0,30)};
}
module.exports={walletPendingDiagnostic};
