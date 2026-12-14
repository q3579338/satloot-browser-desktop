import React from 'react';
import {RotateCw,X} from 'lucide-react';
import BrowserPageSurface from './BrowserPageSurface';
export default function ExtensionSidebar({profile,panel,busy,connected,onOpen,onHide,onManage,onError}){
  return <>
    {panel?.visible&&<aside className="extension-panel" aria-label="钱包插件面板">
      <div className="extension-panel-heading"><strong>{panel.name}</strong>
        <button aria-label="刷新钱包画面" onClick={()=>window.satloot.call('browser.command',{
          id:profile.id,command:'paint',value:{surface:'extension'}}).catch(e=>onError(e.message))}><RotateCw size={15}/></button>
        <button aria-label="收起钱包面板" title="收起面板，保留钱包与待处理请求" onClick={onHide}><X size={17}/></button></div>
      <div className={'extension-panel-status '+(panel.request?'pending':'')}>{panel.request?'钱包请求待处理':'当前环境的官方插件'}<span>{profile.name}</span></div>
      {panel.error&&<div className="browser-error" role="alert">{panel.error}</div>}
      <BrowserPageSurface key={panel.pageId} profileId={profile.id} pageId={panel.pageId}
        navigationKey={profile.view?.pages?.find(page=>page.id===panel.pageId)?.epoch||''}
        surface="extension" busy={busy} connected={connected} dialog={panel.dialog} onError={onError}/>
    </aside>}
  </>;
}
