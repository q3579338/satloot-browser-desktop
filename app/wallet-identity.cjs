const crypto = require('node:crypto');

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const BECH32 = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const CANDIDATE_TTL = 10 * 60 * 1000;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
function invalid(message) { return Object.assign(new Error(message), {code:'WALLET_IDENTITY_INVALID'}); }
function base58Bytes(value) {
  let n = 0n;
  for (const c of value) { const digit = BASE58.indexOf(c); if (digit < 0) return null; n = n * 58n + BigInt(digit); }
  const bytes = [];
  while (n) { bytes.unshift(Number(n & 255n)); n >>= 8n; }
  for (const c of value) { if (c !== '1') break; bytes.unshift(0); }
  return Buffer.from(bytes);
}
function bech32Address(value) {
  if (value !== value.toLowerCase() && value !== value.toUpperCase()) return false;
  const lower = value.toLowerCase(), separator = lower.lastIndexOf('1');
  if (separator < 1 || separator > 40 || lower.length - separator < 7) return false;
  const hrp = lower.slice(0, separator);
  if (!/^[a-z][a-z0-9_-]*$/.test(hrp) || /^(nsec|ncryptsec|.*private.*|.*privkey.*|age-secret-key)$/.test(hrp)) return false;
  const values = [...lower.slice(separator + 1)].map(c => BECH32.indexOf(c));
  if (values.includes(-1)) return false;
  const expanded = [...hrp].map(c => c.charCodeAt(0) >> 5).concat(0, [...hrp].map(c => c.charCodeAt(0) & 31));
  let checksum = 1;
  const generators = [0x3b6a57b2,0x26508e6d,0x1ea119fa,0x3d4233dd,0x2a1462b3];
  for (const v of expanded.concat(values)) {
    const top = checksum >>> 25;
    checksum = ((checksum & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) checksum ^= generators[i];
  }
  checksum >>>= 0;
  if (![1,0x2bc830a3].includes(checksum)) return false;
  const data = values.slice(0,-6), segwit = ['bc','tb','bcrt'].includes(hrp);
  const version = segwit ? data.shift() : null;
  if (segwit && (value.length > 90 || version > 16 || version === undefined || checksum !== (version === 0 ? 1 : 0x2bc830a3))) return false;
  let bits = 0, accumulator = 0, count = 0;
  for (const v of data) { accumulator = ((accumulator << 5) | v) & 0xffff; bits += 5; while (bits >= 8) { bits -= 8; count++; } }
  if (bits >= 5 || ((accumulator << (8 - bits)) & 255)) return false;
  if (segwit) return version === 0 ? [20,32].includes(count) : count >= 2 && count <= 40;
  return ['addr','addr_test','stake','stake_test'].includes(hrp) ? [28,29,56,57].includes(count) : [20,28,32].includes(count);
}
function normalizeAddress(input) {
  if (typeof input !== 'string' || input.length > 256) throw invalid('请只填写公开钱包地址，不要填写私钥、助记词或凭据');
  const address = input.trim();
  if (/^0x[0-9a-f]{40}$/i.test(address)) return '0x' + address.slice(2);
  if (address.length >= 26 && address.length <= 45 && /^[1-9A-HJ-NP-Za-km-z]+$/.test(address)) {
    const bytes = base58Bytes(address);
    // A 32-byte public address cannot be distinguished from arbitrary 32-byte
    // material by syntax alone. This records an address, never ownership proof.
    if (bytes?.length === 32) return address;
    if (bytes?.length === 25) {
      const payload = bytes.subarray(0,21), digest = crypto.createHash('sha256').update(crypto.createHash('sha256').update(payload).digest()).digest();
      if (bytes.subarray(21).equals(digest.subarray(0,4))) return address;
    }
  }
  if (bech32Address(address)) return address;
  throw invalid('地址格式不正确。请粘贴完整的公开地址，不要填写私钥、助记词、登录信息或地址缩写');
}
function field(value, max, name) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) throw invalid(name+'内容过长或格式不正确');
  const text = value.trim();
  if (/(?:0x)?[a-f0-9]{64}|(?:private[ _-]?key|secret[ _-]?key|mnemonic|password|access[ _-]?token)\s*[:=]|\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\./i.test(text) || text.split(/\s+/).length >= 12) throw invalid('请勿在'+name+'中填写私钥、助记词或凭据');
  return text;
}
function publicOrigin(value) {
  try { const url = new URL(value); return ['http:','https:'].includes(url.protocol) && !url.username && !url.password ? url.origin : ''; } catch { return ''; }
}
function profileExists(data, profileId) {
  if (typeof profileId !== 'string' || !UUID.test(profileId) || !data.profiles?.some(p=>p.id===profileId)) throw invalid('环境不存在');
}
function identityFromData(data, profileId) {
  const record = data.walletIdentities?.[profileId];
  if (!record || !data.profiles?.some(p=>p.id===profileId)) return null;
  try {
    const source = record.source === 'site-report' ? 'site-report' : record.source === 'manual' ? 'manual' : null;
    if (!source || !Number.isFinite(Date.parse(record.updatedAt)) || !Number.isFinite(Date.parse(record.observedAt))) return null;
    return {address:normalizeAddress(record.address),chain:field(record.chain,64,'网络'),label:field(record.label,80,'名称'),source,observedAt:record.observedAt,updatedAt:record.updatedAt,...(source==='site-report'&&publicOrigin(record.origin)?{origin:publicOrigin(record.origin)}:{})};
  } catch { return null; }
}
function normalizedCandidates(raw, observedAt) {
  const result = [], seen = new Set();
  for (const row of (Array.isArray(raw)?raw:[]).slice(0,128)) {
    try {
      const address=normalizeAddress(row.address),origin=publicOrigin(row.origin),chain=field(row.chain,64,'网络');
      if (!origin || !/^0x[0-9a-f]{40}$/i.test(address) || (chain && !/^eip155:[0-9]{1,40}$/.test(chain))) continue;
      const key=address.toLowerCase()+'|'+chain+'|'+origin;
      if (!seen.has(key)) { seen.add(key); result.push({address,chain,source:'site-report',origin,observedAt}); }
    } catch {}
  }
  return result.slice(0,64);
}
function createWalletIdentity({vault,getRuntime=()=>null,isTransitioning=()=>false,readAccounts=async()=>[],changed=()=>{},clock=Date.now}) {
  const candidates = new Map();
  const result = profileId => ({profileId,identity:identityFromData(vault.data,profileId)});
  function get({profileId}) { profileExists(vault.data,profileId); return result(profileId); }
  function persist(next) {
    const before=vault.data.walletIdentities;
    vault.data.walletIdentities=next;
    try { vault.persist(); } catch(error) { if(before===undefined)delete vault.data.walletIdentities;else vault.data.walletIdentities=before;throw error; }
  }
  function save({profileId,address,chain,label,source='manual'}) {
    profileExists(vault.data,profileId);
    const normalized={address:normalizeAddress(address),chain:field(chain,64,'网络'),label:field(label,80,'名称')};
    if (!['manual','site-report'].includes(source)) throw invalid('钱包地址来源不正确');
    const timestamp=new Date(clock()).toISOString();
    let observedAt=timestamp,origin;
    if(source==='site-report') {
      const entry=candidates.get(profileId);
      const age=entry?clock()-entry.at:-1;
      const candidate=entry&&age>=0&&age<CANDIDATE_TTL&&entry.values.find(row=>row.address.toLowerCase()===normalized.address.toLowerCase()&&row.chain===normalized.chain);
      if(!candidate)throw invalid('读取结果已过期或地址已修改，请重新读取或改为手动登记');
      observedAt=candidate.observedAt;origin=candidate.origin;
    }
    persist({...vault.data.walletIdentities,[profileId]:{...normalized,source,observedAt,updatedAt:timestamp,...(origin?{origin}:{})}});
    changed();return result(profileId);
  }
  function clear({profileId}) {
    profileExists(vault.data,profileId);
    const next={...vault.data.walletIdentities};delete next[profileId];persist(next);candidates.delete(profileId);changed();return result(profileId);
  }
  async function read({profileId}) {
    profileExists(vault.data,profileId);candidates.delete(profileId);
    const rec=getRuntime(profileId),response=(status,message,values=[])=>({profileId,status,message,candidates:values});
    if(!rec)return response('stopped','环境尚未打开，可直接手动登记公开地址；读取需要现有后台网页已连接钱包。');
    if(rec.role!=='ai')return response('manual','当前为手动浏览，无法直接读取。可手动登记公开地址，或自行交给 Codex 后再读取已连接网页的地址。');
    if(rec.startupStatus||isTransitioning(profileId))return response('unavailable','环境正在连接或切换，请稍后再读取。');
    try {
      const raw=await readAccounts(profileId);
      if(getRuntime(profileId)!==rec||rec.role!=='ai'||isTransitioning(profileId))return response('unavailable','环境状态已变化，请重新读取。');
      profileExists(vault.data,profileId);
      if(raw?.status==='unavailable')return response('unavailable','后台网页暂时无法返回公开地址，可稍后重试或手动登记。');
      const values=normalizedCandidates(raw?.candidates||raw,new Date(clock()).toISOString());
      candidates.set(profileId,{at:clock(),values});
      if(!values.length)return response('no_accounts','现有后台网页没有返回已授权的公开地址。可手动登记；读取不会发起连接、解锁或签名。');
      return response('ok','以下地址由已打开的网站报告，请核对后选择保存；这不代表钱包所有权认证。',values);
    } catch { return response('unavailable','暂时无法读取公开地址，可稍后重试或手动登记。'); }
  }
  return {get,save,clear,read};
}

// Runs only in an already open HTTP(S) page. The two literal RPC methods below
// never request access. No dynamic method, signing, connect, storage or secrets.
async function readPublicAccountsInPage() {
  const timed = fn => new Promise(resolve=>{const timer=setTimeout(()=>resolve(null),1200);Promise.resolve().then(fn).then(value=>{clearTimeout(timer);resolve(value);},()=>{clearTimeout(timer);resolve(null);});});
  try {
    if(!['https:','http:'].includes(location.protocol))return {origin:'',accounts:[]};
    const origin=location.origin,root=window.ethereum;
    if(!root)return {origin,accounts:[]};
    const providers=Array.isArray(root.providers)?root.providers.slice(0,4):[root];
    const groups=await Promise.all(providers.map(async provider=>{
      if(!provider||typeof provider.request!=='function')return [];
      const rows=await timed(()=>provider.request({method:'eth_accounts'}));
      const addresses=(Array.isArray(rows)?rows:[]).slice(0,16).filter(value=>typeof value==='string'&&/^0x[0-9a-f]{40}$/i.test(value));
      if(!addresses.length)return [];
      const chainId=await timed(()=>provider.request({method:'eth_chainId'}));
      const chain=typeof chainId==='string'&&/^0x[0-9a-f]{1,32}$/i.test(chainId)?'eip155:'+BigInt(chainId).toString():'';
      return addresses.map(address=>({address,chain}));
    }));
    return {origin,accounts:groups.flat()};
  } catch { return {origin:'',accounts:[]}; }
}
async function readExistingPageAccounts({pages,getActive=()=>null,evaluate,timeoutMs=4000}) {
  const active=getActive(),ordered=[active,...pages].filter((page,index,all)=>page&&all.indexOf(page)===index&&!page.isClosed()&&publicOrigin(page.url())).slice(0,8);
  let inspectedPages=0;
  const output=await Promise.all(ordered.map(async page=>{
    const origin=publicOrigin(page.url());let timer;
    try {
      const raw=await Promise.race([Promise.resolve().then(()=>evaluate(page,`(${readPublicAccountsInPage.toString()})()`)),new Promise(resolve=>{timer=setTimeout(()=>resolve(null),timeoutMs);})]);
      if(page.isClosed()||publicOrigin(page.url())!==origin||raw?.origin!==origin)return [];
      if(!Array.isArray(raw.accounts))return [];
      inspectedPages++;
      return (Array.isArray(raw.accounts)?raw.accounts:[]).slice(0,64).map(row=>({address:row.address,chain:row.chain,origin}));
    } catch { return []; } finally { clearTimeout(timer); }
  }));
  return {status:ordered.length&&!inspectedPages?'unavailable':'ok',candidates:normalizedCandidates(output.flat(),new Date().toISOString())};
}
module.exports={normalizeAddress,identityFromData,normalizedCandidates,createWalletIdentity,readPublicAccountsInPage,readExistingPageAccounts};
