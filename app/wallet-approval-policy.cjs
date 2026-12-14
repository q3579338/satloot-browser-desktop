'use strict';

// A pure decision module. Its input comes only from the installed wallet
// adapter, never from a browser tool's arguments or a site's isTestnet flag.
const TESTNETS = Object.freeze({
  '11155111': 'Ethereum Sepolia',
  '560048': 'Ethereum Hoodi',
  '84532': 'Base Sepolia',
  '421614': 'Arbitrum Sepolia',
  '97': 'BNB Smart Chain Testnet',
  '4221': 'GenLayer Testnet',
});
const POLICY = Object.freeze({version: 3, transferUsd: '5', approvalUsd: '100', maxPriceAgeMs: 600000});
const ADDRESS = /^0x[0-9a-f]{40}$/i;
const MAX_UINT256 = (1n << 256n) - 1n;
function chain(value) {
  if (typeof value !== 'string' && !Number.isSafeInteger(value)) return null;
  if (!/^(?:0x[0-9a-f]+|[0-9]+)$/i.test(String(value))) return null;
  try { const n=BigInt(value);return n>0n&&n<=MAX_UINT256?n.toString():null; } catch { return null; }
}
function uint(value) {
  if (typeof value !== 'string' || !/^(?:0x[0-9a-f]+|[0-9]+)$/i.test(value)) return null;
  try { const n=BigInt(value);return n>=0n&&n<=MAX_UINT256?n:null; } catch { return null; }
}
function decimal(value) {
  // No binary-float arithmetic at either threshold; exponent strings are
  // expanded exactly before comparison (wallet quotes are often tiny).
  const m=/^(\d{1,80})(?:\.(\d{0,80}))?(?:e([+-]?\d{1,3}))?$/i.exec(String(value));
  if (!m) return null;
  let scale=(m[2]||'').length-Number(m[3]||0),n=BigInt(m[1]+(m[2]||''));
  if (Math.abs(scale)>100) return null;
  if (scale<0) {n*=10n**BigInt(-scale);scale=0;}
  return {n,scale};
}
function multiply(a,b) {return {n:a.n*b.n,scale:a.scale+b.scale};}
function add(a,b) {const scale=Math.max(a.scale,b.scale);return {n:a.n*10n**BigInt(scale-a.scale)+b.n*10n**BigInt(scale-b.scale),scale};}
function exceeds(a,limit) {const b=decimal(limit),scale=Math.max(a.scale,b.scale);return a.n*10n**BigInt(scale-a.scale)>b.n*10n**BigInt(scale-b.scale);}
function format(a) {let s=a.n.toString().padStart(a.scale+1,'0');if(a.scale)s=s.slice(0,-a.scale)+'.'+s.slice(-a.scale);return s.replace(/(\.\d*?)0+$/,'$1').replace(/\.$/,'');}
function fresh(value, now) {const t=Number(value);return Number.isFinite(t)&&t>0&&now-t<=POLICY.maxPriceAgeMs&&t<=now+30000;}
function origin(value) {try {const u=new URL(value);return ['http:','https:'].includes(u.protocol)&&!u.username&&!u.password?u.origin:null;}catch{return null;}}
function parseSignIn(message, from, requestOrigin, now) {
  if (typeof message!=='string'||message.length>12000) return null;
  const lines=message.replace(/\r\n/g,'\n').split('\n');
  const head=/^(.+) wants you to sign in with your Ethereum account:$/.exec(lines[0]||'');
  if (!head||!ADDRESS.test(lines[1]||'')||lines[1].toLowerCase()!==String(from).toLowerCase()) return null;
  const host=origin(head[1].includes('://')?head[1]:'https://'+head[1]);
  if (host!==requestOrigin||/\b(?:permit|allowance|approve|spender|transfer|order|delegate)\b|授权|转账|交易订单/i.test(message)||lines.includes('Resources:')) return null;
  const fields={};
  for(const line of lines){const m=/^(URI|Version|Chain ID|Nonce|Issued At|Expiration Time|Not Before): (.+)$/.exec(line);if(m){if(fields[m[1]])return null;fields[m[1]]=m[2];}}
  if(origin(fields.URI)!==requestOrigin||fields.Version!=='1'||!chain(fields['Chain ID'])||!/^[a-zA-Z0-9]{8,}$/.test(fields.Nonce||''))return null;
  const issued=Date.parse(fields['Issued At']);
  if(!Number.isFinite(issued)||issued>now+60000||now-issued>86400000)return null;
  if(fields['Expiration Time']&&(!Number.isFinite(Date.parse(fields['Expiration Time']))||Date.parse(fields['Expiration Time'])<=now))return null;
  if(fields['Not Before']&&(!Number.isFinite(Date.parse(fields['Not Before']))||Date.parse(fields['Not Before'])>now))return null;
  return {chainId:chain(fields['Chain ID'])};
}
// Quip uses its own wallet-session envelope rather than EIP-4361. Match the
// entire observed envelope; a familiar heading must never allow appended asset
// instructions, a different wallet/domain, or an old/replayed session challenge.
function parseQuipSession(message, from, requestOrigin, now) {
  if(requestOrigin!=='https://account.quip.network'||!ADDRESS.test(from||'')||typeof message!=='string')return null;
  const text=message.replace(/\r\n/g,'\n');
  const prefix='Quip wallet session\n\nBy signing this message you agree to the Terms of Service and Privacy Policy.\n\nBy signing this message you confirm you control this wallet and start a Quip session.\n\nThis session:\n- lasts up to 30 days, or until you sign out or disconnect this wallet\n- lets Quip verify your wallet for actions like checking and burning recovery keys\n- is NOT a transaction and costs no gas or fees\n\nDomain: account.quip.network\nWallet: ';
  if(!text.startsWith(prefix))return null;
  const tail=/^(0x[0-9a-fA-F]{40})\nIssued at: ([0-9]{13})\nNonce: ([0-9a-fA-F]{16,64})\n?$/.exec(text.slice(prefix.length));
  if(!tail||tail[1].toLowerCase()!==from.toLowerCase())return null;
  const issued=Number(tail[2]);
  if(!Number.isSafeInteger(issued)||issued>now+60000||now-issued>600000)return null;
  return {format:'quip-wallet-session',maxSessionDays:30};
}
function parseGenOwnershipTerms(message,from,requestOrigin){
  if(requestOrigin!=='https://airdrop.genlayer.com'||!ADDRESS.test(from||'')||typeof message!=='string'||message.length>12000)return null;
  const text=message.replace(/[ \r\n]+/g,' ').replace(/^ | $/g,'');
  const match=/^I hereby authorize this message as confirmation of ownership for the wallet address: (0x[0-9a-fA-F]{40})\. By signing, I acknowledge that I have read and accepted the Airdrop Terms of Service and Privacy Policy\. The SHA-256 hash of the referenced terms and policy is: ([0-9a-fA-F]{64})\.$/.exec(text);
  if(!match||match[1].toLowerCase()!==from.toLowerCase())return null;
  return {format:'genlayer-ownership-terms-acknowledgement',signatureScope:{classification:'ownership-and-terms-acknowledgement',loginOnly:false,mayAuthorizeAssets:false,documentHashFormatVerified:true,contentsVerified:false,noNonce:true,noExpiry:true,domainScoped:false,chainScoped:false}};
}
function assessWalletRequest(review,{allowedOrigins=[],now=Date.now(),projectId=null,signatureTrust=null}={}) {
  const result=(decision,reason,extra={})=>({decision,reason,policyVersion:POLICY.version,...extra});
  const verify=(reason,extra={})=>result('verify',reason,extra);
  if(!review||review.error)return verify(review?.error||'钱包请求信息暂不可读');
  const r=review.request;
  if(!r||typeof r.id!=='string'||!r.id)return verify('没有唯一的待确认钱包请求');
  const requestOrigin=origin(r.origin);
  if(!requestOrigin||!allowedOrigins.some(value=>origin(value)===requestOrigin))return verify('钱包请求来源未绑定当前任务');
  if(review.button?.intent==='reject'){
    if(!['confirmation-cancel-button','confirm-footer-cancel-button'].includes(review.button.testId)||!/^(?:cancel|reject|取消|拒绝|拒絕)$/i.test(review.button.label||''))return verify('拒绝控件身份未能核实',{scopeCode:'WALLET_REJECT_CONTROL_UNVERIFIED'});
    return result('auto','拒绝当前任务的待处理钱包请求',{kind:'reject',requestKind:r.kind,controlIntent:'reject'});
  }
  // Only the owner-controlled local store supplies this option. Tool arguments,
  // page content and handoff snapshots never grant project signature trust.
  if(['personal_sign','typed_sign'].includes(r.kind)&&signatureTrust?.trusted===true&&signatureTrust.projectId===projectId&&signatureTrust.revision){
    const selected=review.walletContext?.selectedAddress,network=chain(r.chainId),selectedChain=chain(review.walletContext?.chainId);
    if(!ADDRESS.test(r.from||'')||!ADDRESS.test(selected||'')||r.from.toLowerCase()!==selected.toLowerCase())return verify('待签钱包与当前选中账户未能一致核实',{scopeCode:'WALLET_ACCOUNT_UNVERIFIED'});
    if(!network||!selectedChain||network!==selectedChain)return verify('待签网络与钱包当前网络未能一致核实',{scopeCode:'WALLET_CHAIN_UNVERIFIED'});
    const t=r.typedData;
    if(r.kind==='typed_sign'&&(!t||typeof t!=='object'||!t.domain||!t.types||!t.message||typeof t.primaryType!=='string'))return verify('结构化签名信息不完整',{scopeCode:'TYPED_DATA_INCOMPLETE'});
    if(r.kind==='typed_sign'&&t.domain.chainId!==undefined&&chain(t.domain.chainId)!==network)return verify('签名中的网络与钱包请求不一致',{scopeCode:'SIGNED_CHAIN_MISMATCH'});
    return result('auto','已按本机设置信任此项目的签名；不将其宣称为仅登录',{kind:r.kind,chainId:network,projectSignatureTrusted:true,trustRevision:signatureTrust.revision,signatureScope:{classification:'project-trusted',loginOnly:false,mayAuthorizeAssets:true,chainScoped:r.kind==='typed_sign'&&t.domain.chainId!==undefined,primaryType:r.kind==='typed_sign'?t.primaryType.slice(0,100):null,walletWarning:review.alerted===true}});
  }
  if(review.alerted)return result('confirm','钱包对当前请求显示风险提示');
  if(r.kind==='permissions') {
    if(!Array.isArray(r.permissions)||!r.permissions.length||r.permissions.some(k=>!['eth_accounts','endowment:caip25'].includes(k)))return verify('连接请求包含未识别的权限');
    return result('auto','当前任务的钱包连接');
  }
  const network=chain(r.chainId),testnet=network&&TESTNETS[network];
  if(r.kind==='switch_chain')return network?result('auto','当前任务切换钱包网络',{chainId:network,testnet:!!testnet}):verify('网络编号未确认');
  if(r.kind==='personal_sign') {
    const login=parseSignIn(r.message,r.from,requestOrigin,now);
    if(login)return result('auto','已核对来源、账户和有效期的登录签名',{chainId:login.chainId,testnet:!!TESTNETS[login.chainId]});
    const quip=parseQuipSession(r.message,r.from,requestOrigin,now);
    if(quip)return result('auto','已核对 QUIP 网站、钱包和新会话挑战的登录签名',{...quip,chainId:network,testnet:!!testnet});
    const gen=parseGenOwnershipTerms(r.message,r.from,requestOrigin);
    if(gen){
      const selected=review.walletContext?.selectedAddress,selectedChain=chain(review.walletContext?.chainId);
      if(!ADDRESS.test(selected||'')||selected.toLowerCase()!==r.from.toLowerCase())return verify('GEN 待签账户与钱包选中账户不一致',{scopeCode:'WALLET_ACCOUNT_UNVERIFIED'});
      if(network!=='4221'||selectedChain!==network)return verify('GEN 待签链与钱包当前链未能一致核实为 4221',{scopeCode:'WALLET_CHAIN_UNVERIFIED'});
      return result('auto','已核对 GEN 固定的钱包所有权及条款/隐私声明格式；不属于纯登录声明',{...gen,kind:r.kind,chainId:network,testnet:!!testnet});
    }
    return verify('签名内容不匹配已支持的普通登录格式，且本项目未启用签名信任',{scopeCode:'LOGIN_FORMAT_UNRECOGNIZED',signatureScope:{classification:'unrecognized',loginOnly:null,mayAuthorizeAssets:null}});
  }
  if(r.kind==='typed_sign') {
    const t=r.typedData;
    if(!t||typeof t!=='object'||!t.domain||!t.types||!t.message)return verify('结构化签名信息不完整');
    const signedChain=chain(t.domain.chainId);
    if(!signedChain||network&&signedChain!==network)return verify('签名网络缺失或与请求网络不一致');
    if(TESTNETS[signedChain])return result('auto','签名限定在已核实的测试网',{chainId:signedChain,testnet:true});
    if(t.primaryType!=='Permit'||!ADDRESS.test(t.domain.verifyingContract||''))return verify(t.primaryType==='QuipSignedHash'?'QUIP 仅提供待签哈希，缺少哈希原文，无法证明只用于登录；本项目未启用签名信任':'尚未识别此签名的资产权限范围；本项目未启用签名信任',{scopeCode:t.primaryType==='QuipSignedHash'?'HASH_PREIMAGE_UNAVAILABLE':'SIGNATURE_SCOPE_UNRECOGNIZED',signatureScope:{classification:'unrecognized',loginOnly:null,mayAuthorizeAssets:null,primaryType:typeof t.primaryType==='string'?t.primaryType.slice(0,100):null}});
    const expected={owner:'address',spender:'address',value:'uint256',nonce:'uint256',deadline:'uint256'};
    const fields=t.types.Permit;
    if(!Array.isArray(fields)||fields.length!==5||fields.some(f=>expected[f.name]!==f.type)||new Set(fields.map(f=>f.name)).size!==5||!ADDRESS.test(t.message.owner||'')||!ADDRESS.test(t.message.spender||'')||t.message.owner.toLowerCase()!==String(r.from).toLowerCase()||uint(String(t.message.nonce))===null||uint(String(t.message.deadline))===null||BigInt(t.message.deadline)*1000n<=BigInt(now))return verify('Permit 结构或账户未能核实');
    return valueDecision('approval',String(t.message.value),t.domain.verifyingContract,signedChain,0n);
  }
  if(r.kind!=='transaction')return verify('钱包请求类型尚未支持自动确认');
  if(!network)return verify('交易链 ID 未确认');
  if(!ADDRESS.test(r.from||'')||r.to&&!ADDRESS.test(r.to))return verify('交易地址格式未确认');
  if(uint(r.value??'0x0')===null||typeof r.data!=='string'||!/^0x(?:[0-9a-f]{2})*$/i.test(r.data))return verify('交易值或调用数据不完整');
  if(testnet)return result('auto','交易限定在已核实的测试网',{chainId:network,testnet:true});
  const value=uint(r.value??'0x0'),data=r.data.toLowerCase();
  const gas=uint(r.gas),price=uint(r.maxFeePerGas??r.gasPrice);
  if(gas===null||price===null)return verify('最大网络费用尚未就绪');
  const fee=gas*price;
  if(/^0xa22cb465[0-9a-f]{128}$/.test(data)&&BigInt('0x'+data.slice(74))===1n)return result('confirm','主网全部资产操作授权',{kind:'approval',chainId:network,unlimited:true});
  if(data==='0x'&&r.to)return valueDecision('transfer',value.toString(),null,network,fee);
  if(/^0x(?:a9059cbb|095ea7b3)[0-9a-f]{128}$/.test(data)&&value===0n&&r.to){
    if(!/^0{24}/.test(data.slice(10,74)))return verify('代币操作地址编码不正确');
    return valueDecision(data.startsWith('0x095ea7b3')?'approval':'transfer',BigInt('0x'+data.slice(74)).toString(),r.to,network,fee);
  }
  return verify('合约调用的资产影响尚未解析');

  function valueDecision(kind,raw,token,chainId,fee) {
    const amount=uint(raw);
    if(amount===null)return verify('资产金额未能核实');
    if(kind==='approval'&&amount===MAX_UINT256)return result('confirm','主网无限额度授权',{kind,chainId,unlimited:true});
    const v=review.valuation;
    if(!v||chain(v.chainId)!==chainId)return verify('资产报价与请求链不一致');
    const native=decimal(v.native?.usd);
    if(!native||native.n<=0n||!fresh(v.native?.updatedAt,now))return verify('原生资产美元报价缺失或过期');
    let units=18,quote=native;
    if(token){
      const info=v.tokens?.[token.toLowerCase()];
      if(!info||!Number.isInteger(info.decimals)||info.decimals<0||info.decimals>36||info.isNft===true||!fresh(info.updatedAt,now))return verify('代币精度或报价缺失、过期');
      const relative=decimal(info.priceInNative);
      if(!relative||relative.n<=0n)return verify('代币价格不能按零值计算');
      units=info.decimals;quote=multiply(relative,native);
    }
    const value=multiply({n:amount,scale:units},quote),feeValue=multiply({n:fee,scale:18},native);
    const limit=kind==='approval'?POLICY.approvalUsd:POLICY.transferUsd;
    const summary={kind,chainId,usd:format(value),maximumFeeUsd:format(feeValue),limitUsd:limit,token:token||null};
    if(exceeds(value,limit))return result('confirm',kind==='approval'?'主网授权超过 100 USDT 等值':'主网转账超过 5 USDT 等值',summary);
    if(exceeds(feeValue,POLICY.transferUsd))return result('confirm','最大网络费用超过 5 USDT 等值',summary);
    return result('auto',kind==='approval'?'主网有限额度授权在已授权范围内':'主网小额转账在已授权范围内',summary);
  }
}
module.exports={assessWalletRequest,POLICY,TESTNETS,chain,decimal,parseSignIn,parseQuipSession,parseGenOwnershipTerms};
