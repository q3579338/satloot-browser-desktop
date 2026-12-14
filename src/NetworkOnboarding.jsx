import React from 'react';
import {Globe} from 'lucide-react';

export default function NetworkOnboarding({data,onImport,onDismiss}){
  // Existing environments already have a usable system/direct/manual/selected
  // route choice. An old missing onboarding flag must not require setup again.
  if(data.onboardingDone||data.profiles?.length||data.proxies?.length)return null;
  return <div className="first-use">
    <div><Globe size={21}/><strong>网络线路，可按需添加</strong><span>默认使用本机网络和代理，可以直接创建环境。</span></div>
    <div><button onClick={onImport}>添加 V2Ray 线路</button><button onClick={onDismiss}>知道了</button></div>
  </div>;
}
