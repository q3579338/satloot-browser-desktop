const {credentialWallets}=require('./credential-wallet.cjs');
function walletSecretOrigins(profile,name){if(/^site-(?:quip-|web-)/i.test(name))return [];const provider=({'wallet-password':'metamask','unisat-password':'unisat','binance-password':'binance'})[name],recovery=/seed|mnemonic|private[-_]?key/i.test(name);if(!provider&&!recovery)return null;return credentialWallets(profile).filter(e=>e.enabled&&(provider?e.provider===provider:['metamask','binance','unisat'].includes(e.provider))&&/^[a-p]{32}$/.test(e.chromeId)).map(e=>'chrome-extension://'+e.chromeId);}
function isRecoveryPage(dom){
  if(location.protocol!=='chrome-extension:')return false;
  // Standalone callers (screenshots, human-control and recipes) need the same
  // open-shadow recovery boundary as the isolated agent, before returning data.
  const roots=[document];let count=0;
  if(!dom)for(let i=0;i<roots.length;i++)for(const e of roots[i].querySelectorAll('*')){
    if(++count>50000)return true;
    if(e.shadowRoot)roots.push(e.shadowRoot);
  }
  const query=s=>dom?dom.query(s):roots.flatMap(root=>[...root.querySelectorAll(s)]);
  const visible=s=>query(s).some(e=>dom?dom.visible(e):e.getClientRects().length);
  if(/reveal|recovery|export|private.?key|mnemonic|srp/i.test(location.hash)||visible('[data-testid^="multichain-private-key-value-"],[data-testid*="reveal-seed"],[data-testid*="seed-phrase"]'))return true;
  const text=dom?dom.text(document.body,100000):roots.map(root=>(root===document?document.body:root)?.textContent||(root===document?document.body:root)?.innerText||'').join('\n');
  const labels=/recovery phrase|seed phrase|mnemonic|private key|助记词|助記詞|私钥|私鑰/i.test(text);
  if(!labels)return false;
  return visible('textarea,input[type=password]')||/(?:0x)?\b[a-f0-9]{64}\b/i.test(text)||(text.match(/(?:^|\n)\s*(?:\d+[. ]\s*)?[a-z]{3,10}\s*(?=\n|$)/g)||[]).length>=12;
}
module.exports={walletSecretOrigins,isRecoveryPage};
