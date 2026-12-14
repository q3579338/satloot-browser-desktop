'use strict';

// Runs in the installed MetaMask page's main world. Only the explicit review
// fields below cross the CDP boundary. Never return the wallet's entire state.
async function walletReviewSnapshot(options = {}) {
  const fail = error => ({error});
  if (location.protocol !== 'chrome-extension:' || location.host !== options.extensionId) return fail('钱包页面来源已变化');
  if (typeof window.stateHooks?.getCleanAppState !== 'function') return fail('此钱包版本未提供可核实的请求状态');
  let clean;
  try { clean = await window.stateHooks.getCleanAppState(); } catch { return fail('钱包请求状态暂不可读'); }
  if (location.protocol !== 'chrome-extension:' || location.host !== options.extensionId) return fail('钱包页面来源已变化');
  const m = clean?.metamask;
  if (!m || typeof m !== 'object') return fail('钱包请求状态格式尚未识别');
  const scalar = v => typeof v === 'string' || typeof v === 'number' ? String(v) : '';
  const decodeHex = hex => {
    // MetaMask's main world intentionally removes TextDecoder/Uint8Array from
    // globals. Decode strict UTF-8 using ordinary scalar operations instead.
    const bytes=(hex.slice(2).match(/../g)||[]).map(h=>parseInt(h,16));let out='';
    for(let i=0;i<bytes.length;){
      const first=bytes[i++];let code=first,count=0,min=0;
      if(first>=0xc2&&first<=0xdf){code=first&31;count=1;min=0x80;}
      else if(first>=0xe0&&first<=0xef){code=first&15;count=2;min=0x800;}
      else if(first>=0xf0&&first<=0xf4){code=first&7;count=3;min=0x10000;}
      else if(first>=0x80)throw Error('Invalid UTF-8');
      for(let j=0;j<count;j++){const next=bytes[i++];if(next===undefined||next<0x80||next>0xbf)throw Error('Invalid UTF-8');code=code*64+(next&63);}
      if(code<min||code>0x10ffff||code>=0xd800&&code<=0xdfff)throw Error('Invalid UTF-8');
      out+=code<=0xffff?String.fromCharCode(code):String.fromCharCode(0xd800+((code-0x10000)>>10),0xdc00+((code-0x10000)&1023));
    }
    return out;
  };
  const network = clientId => {
    if (!clientId) return '';
    for (const n of Object.values(m.networkConfigurationsByChainId || {}))
      if (n.rpcEndpoints?.some(e => e.networkClientId === clientId)) return scalar(n.chainId);
    return '';
  };
  const requests = new Map();
  const add = r => { if (r.id) requests.set(r.id, r); };
  for (const tx of (Array.isArray(m.transactions) ? m.transactions : [])) {
    if (tx.status !== 'unapproved') continue;
    const p = tx.txParams || {};
    add({id:scalar(tx.id),kind:'transaction',origin:scalar(tx.origin),chainId:scalar(tx.chainId) || network(tx.networkClientId),
      from:scalar(p.from),to:scalar(p.to),value:scalar(p.value || '0x0'),data:scalar(p.data || '0x'),
      gas:scalar(p.gas),gasPrice:scalar(p.gasPrice),maxFeePerGas:scalar(p.maxFeePerGas) || undefined,
      alerted:!!tx.simulationFails || !!tx.simulationFailure || ['MALICIOUS','WARNING'].includes(tx.securityAlertResponse?.result_type)});
  }
  for (const [field,kind] of [['unapprovedPersonalMsgs','personal_sign'],['unapprovedTypedMessages','typed_sign']]) {
    for (const msg of Object.values(m[field] || {})) {
      const p = msg.msgParams || {};
      const r = {id:scalar(msg.id),kind,origin:scalar(p.origin || msg.origin),chainId:scalar(msg.chainId || p.chainId) || network(p.networkClientId || msg.networkClientId),from:scalar(p.from)};
      if (kind === 'personal_sign') {
        const data = scalar(p.data);
        if (data.length > 24002) return fail('签名内容过长，需本人核对');
        try { r.message = /^0x(?:[0-9a-f]{2})*$/i.test(data) ? decodeHex(data) : data; }
        catch { return fail('签名文本编码未识别'); }
      } else {
        if (JSON.stringify(p.data)?.length > 64000) return fail('结构化签名过长，需本人核对');
        try { r.typedData = typeof p.data === 'string' ? JSON.parse(p.data) : p.data; } catch { return fail('结构化签名无法解析'); }
      }
      add(r);
    }
  }
  for (const a of Object.values(m.pendingApprovals || {})) {
    const id = scalar(a.id);
    if (requests.has(id)) continue;
    const d = a.requestData || {}, type = a.type;
    if (['wallet_requestPermissions','eth_requestAccounts'].includes(type)) {
      const permissions = d.permissions || d.requestedPermissions;
      add({id,kind:'permissions',origin:scalar(a.origin || d.origin),permissions:permissions && typeof permissions === 'object' ? Object.keys(permissions) : type === 'eth_requestAccounts' ? ['eth_accounts'] : []});
    } else if (type === 'wallet_switchEthereumChain') {
      add({id,kind:'switch_chain',origin:scalar(a.origin || d.origin),chainId:scalar(d.chainId)});
    } else {
      // Unrecognized approvals count too; never pick one convenient request
      // while another request, permission, or snap approval remains pending.
      add({id,kind:'unknown',origin:scalar(a.origin || d.origin)});
    }
  }
  if (requests.size !== 1) return fail(requests.size ? '钱包有多个待确认请求，需逐个核对当前请求' : '钱包当前没有可核实的待确认请求');
  const request = [...requests.values()][0];
  const visible = e => !!e && !!e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden' && getComputedStyle(e).display !== 'none';
  const text = e => (e.getAttribute('aria-label') || e.innerText || e.textContent || '').replace(/\s+/g,' ').trim();
  const submitIds = ['confirmation-submit-button','confirm-footer-button','confirm-btn'];
  const rejectIds = ['confirmation-cancel-button','confirm-footer-cancel-button'];
  const intent=options.controlIntent||'confirm';
  if(!['confirm','reject','target'].includes(intent)||intent==='target'&&!options.selector&&!options.label)return fail('钱包控件操作类型未能核实');
  const ids=intent==='reject'?rejectIds:intent==='target'?[...submitIds,...rejectIds]:submitIds;
  let buttons = [...document.querySelectorAll('button')].filter(e => visible(e) && !e.disabled && e.getAttribute('aria-disabled') !== 'true' && (intent==='target'||ids.includes(e.getAttribute('data-testid'))));
  if (options.selector) {
    let selected; try { selected = [...document.querySelectorAll(options.selector)]; } catch { return fail('钱包按钮选择器无效'); }
    if (selected.length !== 1) return fail('钱包按钮不是唯一目标');
    buttons = buttons.filter(e => e === selected[0]);
  } else if (options.label) buttons = buttons.filter(e => text(e) === options.label.replace(/\s+/g,' ').trim());
  if (buttons.length !== 1||!ids.includes(buttons[0].getAttribute('data-testid'))) return fail('当前钱包确认/拒绝目标未能唯一核实为可信控件');
  const button = buttons[0], networkId = request.chainId;
  const controlIntent=rejectIds.includes(button.getAttribute('data-testid'))?'reject':'confirm';
  const negative=/^(?:cancel|reject|取消|拒绝|拒絕)$/i.test(text(button));
  if(controlIntent==='reject'&&!negative||controlIntent==='confirm'&&negative)return fail('钱包控件名称与确认/拒绝身份不一致');
  const numeric = v => {try {return BigInt(v).toString();} catch {return null;}};
  const config = Object.values(m.networkConfigurationsByChainId || {}).find(n => numeric(n.chainId) === numeric(networkId));
  const rate = m.currencyRates?.[config?.nativeCurrency];
  const ms = v => { if (typeof v === 'string' && !/^\d+(?:\.\d+)?$/.test(v)) return Date.parse(v); const n=Number(v);return n<1e12?n*1000:n; };
  const valuation = {chainId:networkId,native:{usd:scalar(rate?.usdConversionRate),updatedAt:ms(rate?.conversionDate)},tokens:{}};
  const tokenAddress = request.kind === 'typed_sign' ? request.typedData?.domain?.verifyingContract : request.to;
  if (tokenAddress) {
    const chainKey = Object.keys(m.allTokens || {}).find(c => numeric(c) === numeric(networkId));
    const list = Object.values(m.allTokens?.[chainKey] || {}).flat();
    // m.tokens is the currently selected chain, which need not be the pending
    // request's chain. Never value an address using another chain's decimals.
    const tokens = list.filter(t => t && typeof t === 'object');
    const token = tokens.find(t => t.address?.toLowerCase() === tokenAddress.toLowerCase());
    const marketKey = Object.keys(m.marketData || {}).find(c => numeric(c) === numeric(networkId));
    const entry = Object.entries(m.marketData?.[marketKey] || {}).find(([address]) => address.toLowerCase() === tokenAddress.toLowerCase())?.[1];
    if (token && entry) valuation.tokens[tokenAddress.toLowerCase()] = {decimals:token.decimals,isNft:token.isERC721 === true || token.isERC1155 === true,priceInNative:scalar(entry.price),updatedAt:ms(entry.lastUpdated)};
  }
  const riskText = [...document.querySelectorAll('[role="alert"], [data-testid*="alert"]')].filter(visible).map(e=>text(e)).join(' ');
  const internal=m.internalAccounts,selectedId=internal?.selectedAccount;
  const selectedAddress=scalar(m.selectedAddress||internal?.accounts?.[selectedId]?.address);
  const selectedChain=network(m.domains?.[request.origin]||m.selectedNetworkClientId)||scalar(m.providerConfig?.chainId);
  const walletContext={selectedAddress:/^0x[0-9a-f]{40}$/i.test(selectedAddress)?selectedAddress:null,chainId:selectedChain||null};
  const packet = {request,valuation,walletContext,alerted:request.alerted === true || /malicious|suspicious|scam|unsafe|danger|恶意|可疑|诈骗|不安全|风险|危險|危险/i.test(riskText),button:{testId:button.getAttribute('data-testid'),label:text(button),intent:controlIntent}};
  // Compare and dispatch in the same JS continuation. There is no second
  // generic click and no await between the final comparison and dispatch.
  if (options.expected) {
    if (JSON.stringify(packet) !== options.expected) return fail('钱包请求已变化，需重新读取；未点击');
    if (!options.deadlineAt || Date.now() >= options.deadlineAt) return fail('钱包操作已过期；未点击');
    button.click();
    return {applied:true,requestId:request.id,controlIntent,...(controlIntent==='reject'?{rejected:true,rejectionDispatched:true,requestRejected:null,pendingCleared:null}:{})};
  }
  return packet;
}

module.exports = {walletReviewSnapshot};
