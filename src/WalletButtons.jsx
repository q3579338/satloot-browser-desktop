import React from 'react';
import {Puzzle} from 'lucide-react';

export default function WalletButtons({profile,panel,onOpen,onManage}){
  return <div className="wallet-buttons" aria-label="钱包插件">
    {profile.extensions.filter(e=>e.enabled).map(e=><button key={e.id} type="button"
      className={'wallet-icon '+(panel?.visible&&panel.extensionId===e.id?'active':'')}
      aria-label={'打开插件 '+e.name} title={e.name} onClick={()=>onOpen(e.id)}>
      <Puzzle size={18}/>
      {panel?.request&&panel.extensionId===e.id&&<i className="wallet-pending-dot"/>}
    </button>)}
    <button type="button" className="wallet-icon" aria-label="管理浏览器插件" title="扩展与钱包 · 管理未启用插件" onClick={onManage}><Puzzle size={18}/></button>
  </div>;
}
