'use strict';
// Suppress automatic translation offers, not user-requested translation.
// Startup arguments only; never change profile preferences or extensions.
const PLAYWRIGHT_VERSION='1.64.1';
const PLAYWRIGHT_DISABLED_FEATURES=Object.freeze(["AvoidUnnecessaryBeforeUnloadCheckSync", "DestroyProfileOnBrowserClose", "DialMediaRouteProvider", "GlobalMediaControls", "HttpsUpgrades", "LensOverlay", "MediaRouter", "PaintHolding", "ThirdPartyStoragePartitioning", "BlockOriginHeaderModificationOnRedirect", "AvoidCorsURLLoaderRestartOnRedirect", "Translate", "AutoDeElevate", "OptimizationHints", "NetworkTimeServiceQuerying", "AimEnabled", "msForceBrowserSignIn", "msEdgeUpdateLaunchServicesPreferredVersion"]);
const NATIVE_DISABLED_FEATURES=Object.freeze(['OmniboxEverywhere','AimEnabled','WebUIOmniboxAimPopup','Aim3pEntrypoint']);
function nativeUiArguments(runtime,{automation=false}={}){
 if(runtime?.edition==='google-chrome')return ['--disable-translate-trigger'];
 if(runtime?.edition!=='satloot-chromium')return [];
 if(automation&&require('playwright-core/package.json').version!==PLAYWRIGHT_VERSION)throw Error('浏览器自动化依赖版本已变化，请先核对保留的默认功能策略');
 return ['--disable-translate-trigger','--disable-features='+[...new Set([...(automation?PLAYWRIGHT_DISABLED_FEATURES:[]),...NATIVE_DISABLED_FEATURES])].join(',')];
}
module.exports={nativeUiArguments,NATIVE_DISABLED_FEATURES,PLAYWRIGHT_DISABLED_FEATURES,PLAYWRIGHT_VERSION};
