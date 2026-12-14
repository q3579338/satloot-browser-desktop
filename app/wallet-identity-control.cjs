const {normalizeAddress} = require('./wallet-identity.cjs');

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const METHODS = Object.freeze(['get','read','save','clear']);
function invalid(message) { return Object.assign(new Error(message), {code:'INVALID_ARGUMENT'}); }
function object(value, allowed, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid(label+'必须是对象');
  if (Object.keys(value).some(key=>!allowed.includes(key))) throw invalid(label+'包含不支持的字段');
  return value;
}
function profileId(value) {
  if (typeof value !== 'string' || !UUID.test(value)) throw invalid('请指定完整的环境 ID');
  return value;
}
function validateRequest(id, payload) {
  profileId(id);
  object(payload,['method','mode','input'],'钱包登记请求');
  if (!Object.hasOwn(payload,'method') || !METHODS.includes(payload.method)) throw invalid('仅支持 get、read、save、clear 钱包登记操作');
  const mode = payload.mode === undefined ? 'readOnly' : payload.mode;
  if (!['readOnly','workspaceWrite'].includes(mode)) throw invalid('钱包登记权限模式不正确');
  if (['save','clear'].includes(payload.method) && mode !== 'workspaceWrite') throw Object.assign(new Error('只读请求不能保存或清除钱包登记'), {code:'READ_ONLY'});
  const input = object(payload.input === undefined ? {} : payload.input,payload.method==='save'?['address','chain','label','source']:[],'钱包登记参数');
  const normalized = {};
  if (payload.method === 'save') {
    normalized.address = normalizeAddress(input.address);
    for (const [key,max] of [['chain',64],['label',80]]) {
      if (input[key] === undefined) continue;
      if (typeof input[key] !== 'string' || input[key].length > max || /[\u0000-\u001f\u007f]/.test(input[key])) throw invalid('钱包登记'+key+'格式不正确');
      normalized[key] = input[key];
    }
    if (input.source !== undefined && !['manual','site-report'].includes(input.source)) throw invalid('钱包地址来源不正确');
    normalized.source = input.source === undefined ? 'manual' : input.source;
  }
  return {profileId:id,method:payload.method,mode,input:normalized};
}
function validateJob(job) {
  object(job,['id','action','profileId','method','mode','input','createdAt'],'本机钱包登记调用');
  if (job.action !== 'wallet-identity' || typeof job.id !== 'string' || !UUID.test(job.id)) throw invalid('本机钱包登记调用格式不正确');
  return validateRequest(job.profileId,{method:job.method,mode:job.mode,input:job.input});
}
function parseArguments(args) {
  if (!Array.isArray(args) || args[0] !== 'wallet-identity') throw invalid('钱包登记命令不正确');
  let owner = false, selected;
  for (let i=1;i<args.length;i++) {
    if (args[i] === '--owner' && !owner) owner = true;
    else if (args[i] === '--profile' && selected === undefined) selected = profileId(args[++i]);
    else throw invalid('钱包登记仅接受 --owner 和 --profile 参数');
  }
  if (!owner) throw Object.assign(new Error('钱包登记仅允许本机所有者通道访问'), {code:'OWNER_REQUIRED'});
  return profileId(selected);
}
module.exports = {METHODS,validateRequest,validateJob,parseArguments};
