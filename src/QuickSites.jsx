import React from 'react';

// Navigation shortcuts are a menu, not another row of browser tabs. Chrome
// owns the actual tab strip, omnibox, bookmarks and extension controls.
export default function QuickSites({workspace,disabled,onOpen,onWorkspace}) {
 const sites=[['项目工作台',onWorkspace?'satloot:workspace':workspace],['Claude','https://claude.ai/'],['Google','https://www.google.com/'],['X / 推特','https://x.com/'],['Discord','https://discord.com/app']];
 return <select className="native-sites-menu" aria-label="常用网站" value="" disabled={disabled} onChange={event=>{if(event.target.value==='satloot:workspace')onWorkspace?.();else if(event.target.value)onOpen(event.target.value);}}>
  <option value="" disabled>常用网站</option>
  {sites.filter(([,url])=>url).map(([name,url])=><option key={name} value={url}>{name}</option>)}
 </select>;
}
