'use strict';

// Native wallet credentials are granted only by a local catalog read. Ordinary
// profile fields (including imported JSON) cannot grant a native extension access.
const {refreshNativeExtensions,OFFICIAL_PROVIDERS}=require('./native-extension-catalog.cjs');
const CHROME_ID=/^[a-p]{32}$/;
const PROVIDERS=new Set(['metamask','unisat','binance']);
const nativeGrants=new WeakMap();
const failure=(code,message)=>Object.assign(Error(message),{code});
const managedWallets=profile=>(profile.extensions||[]).filter(extension=>
 extension.storage!=='chrome-native'&&PROVIDERS.has(extension.provider)&&CHROME_ID.test(extension.chromeId||''));
function catalog({folder,profile}){
 return refreshNativeExtensions({folder,profileId:profile.id,extensions:(profile.extensions||[]).filter(extension=>extension.storage!=='chrome-native')});
}
function trustedNative(extension){
 return extension.storage==='chrome-native'&&extension.available===true&&extension.registered===true&&
  extension.enabled===true&&extension.status==='enabled'&&PROVIDERS.has(extension.provider)&&
  OFFICIAL_PROVIDERS[extension.chromeId]===extension.provider;
}
function nativeWallets(report){return report.complete===true?report.nativeExtensions.filter(trustedNative):[];}
function createCredentialProfile({folder,profile}){
 const copy={...profile,extensions:(profile.extensions||[]).map(extension=>({...extension}))};
 const report=catalog({folder,profile:copy});
 nativeGrants.set(copy,{folder,profileId:copy.id,managed:copy.extensions.map(extension=>({...extension})),ids:new Set(nativeWallets(report).map(extension=>extension.chromeId))});
 return copy;
}
function credentialWallets(profile){
 const managed=managedWallets(profile).filter(extension=>extension.enabled===true).map(extension=>({...extension}));
 const grant=nativeGrants.get(profile);
 if(!grant||profile.id!==grant.profileId)return managed;
 // Recheck before using a credential, so disabling/removing a wallet after
 // startup cannot leave a stale origin grant. The managed install list is intact.
 const latest=catalog({folder:grant.folder,profile:{id:grant.profileId,extensions:grant.managed}});
 return [...managed,...nativeWallets(latest).filter(extension=>grant.ids.has(extension.chromeId)).map(extension=>({...extension}))];
}
function resolveCredentialWallet({folder,profile,provider,allowDisabledManaged=false}){
 if(!PROVIDERS.has(provider))throw failure('WALLET_PROVIDER','不支持此钱包的自动解锁');
 const managed=managedWallets(profile).filter(extension=>extension.provider===provider);
 if(managed.length>1)throw failure('WALLET_AMBIGUOUS','此环境有多个同类钱包，请先核对扩展');
 if(managed.length){
  if(!managed[0].enabled&&!allowDisabledManaged)throw failure('WALLET_DISABLED','请先启用此环境的钱包');
  return {...managed[0]};
 }
 const report=catalog({folder,profile});
 if(!report.complete)throw failure('WALLET_UNVERIFIED','钱包安装信息暂时无法确认，请刷新扩展列表后重试');
 const found=report.nativeExtensions.filter(extension=>extension.provider===provider&&OFFICIAL_PROVIDERS[extension.chromeId]===provider);
 if(found.length!==1)throw failure(found.length?'WALLET_AMBIGUOUS':'WALLET_NOT_INSTALLED','没有找到可确认身份的此环境钱包');
 const extension=found[0];
 if(!extension.available||!extension.registered||extension.status==='unknown')throw failure('WALLET_UNVERIFIED','钱包文件已保留，但安装状态尚未确认；请先在浏览器扩展页核对');
 if(!trustedNative(extension))throw failure('WALLET_DISABLED','请先在浏览器扩展页启用此钱包，再设置自动解锁');
 return {...extension};
}
module.exports={createCredentialProfile,credentialWallets,resolveCredentialWallet};
