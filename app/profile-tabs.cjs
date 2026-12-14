const {extensionPage, environmentPages, restoreExtensionUrl} = require('./extension-pages.cjs');

// Only a wallet's ordinary landing document is a singleton at startup. Do not
// coalesce website tabs, account/connection requests, notifications or query URLs.
function walletLandingKey(url, profile) {
  const item = extensionPage(url, profile);
  if (!item) return null;
  const entry = {metamask:'/home.html',binance:'/index.html',unisat:'/index.html'}[item.extension.provider];
  if (!entry || item.pathname !== entry) return null;
  const parsed = new URL(url);
  if (parsed.search || !/^#?\/?(?:(?:onboarding|initialize)(?:\/[^?#]*)?|unlock)?$/.test(parsed.hash)) return null;
  // URL.origin is "null" for chrome-extension: URLs; use the actual extension
  // host so separate wallets can never be merged with one another.
  return parsed.protocol + '//' + parsed.host + entry;
}

function planTabs(savedTabs, profile, taskPageIds = new Set()) {
  const selected = [], homes = new Map();
  for (const saved of savedTabs) {
    const next = {...saved, url:restoreExtensionUrl(saved.url, profile)};
    const key = walletLandingKey(next.url, profile);
    if (!key) { selected.push(next); continue; }
    const prior = homes.get(key);
    if (!prior) { homes.set(key, next); selected.push(next); continue; }
    // Retain separately bound task tabs; they must not silently switch identity.
    if (taskPageIds.has(next.id)) {
      if (taskPageIds.has(prior.id)) selected.push(next);
      else { selected[selected.indexOf(prior)] = next; homes.set(key, next); }
    }
  }
  return selected;
}

async function restoreProfileTabs({context,profile,savedTabs,newtab,allowed,taskPageIds=new Set(),onNotice=()=>{}}) {
  const plan=planTabs(savedTabs,profile,taskPageIds),used=new Set(),restored=[];
  const live=()=>environmentPages(context,profile);
  const navigate=async(page,url)=>{
    try { await page.goto(url,{waitUntil:'domcontentloaded',timeout:15000}); }
    catch { onNotice('有页面暂时未加载完成，可在原生地址栏重试；环境数据已保留'); }
  };
  for(const saved of plan){
    const url=allowed(saved.url)?saved.url:newtab,key=walletLandingKey(url,profile);
    let page=key&&live().find(p=>!used.has(p)&&walletLandingKey(p.url(),profile)===key);
    const reused=!!page;
    page ||= live().find(p=>!used.has(p)&&p.url()==='about:blank') || await context.newPage();
    used.add(page);page.__satlootPageId=saved.id;restored.push(page);
    // An extension may already be routing its own onboarding page. Keep that
    // live document instead of restarting it with a second navigation.
    if(!reused&&page.url()!==url)await navigate(page,url);
  }
  const keep=new Map();
  for(const page of [...restored,...live()]){
    if(page.isClosed())continue;
    const key=walletLandingKey(page.url(),profile);if(!key)continue;
    if(!keep.has(key)){keep.set(key,page);continue;}
    if(keep.get(key)!==page&&!taskPageIds.has(page.__satlootPageId))await page.close({runBeforeUnload:false});
  }
  let active=restored.find(p=>!p.isClosed()&&!extensionPage(p.url(),profile)) || live().find(p=>!extensionPage(p.url(),profile));
  active ||= await context.newPage();
  if(profile.template==='claude'){
    const matches=page=>{try{return new URL(page.url()).hostname==='claude.ai';}catch{return false;}};
    active=live().find(matches)||active;
    if(!matches(active))await navigate(active,require('./profile-template-policy.cjs').CLAUDE_HOME);
  }
  if(active.url()==='about:blank')await navigate(active,plan.length?newtab:(profile.home||newtab));
  return {active,restored:restored.filter(p=>!p.isClosed()),merged:Math.max(0,savedTabs.length-plan.length)};
}

module.exports={walletLandingKey,planTabs,restoreProfileTabs};
