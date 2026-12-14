import {createHash, randomUUID} from 'node:crypto';
import {BrowserTools, browserTools} from './agent-tools.mjs';
import validation from './workspace-task-tools.cjs';
const {handoffId:checkHandoffId, validateMetadata} = validation;
const object = (properties, required) => ({type:'object', properties, required, additionalProperties:false});
const text = {type:'string'}, tools = browserTools[0].tools;
export const workspaceTaskTools = [
  {name:'workspace_task', description:'读取 SATLOOT 本机交接任务及唯一绑定环境。只读任务记录，不启动浏览器；问题继续在当前 AI 对话处理。', inputSchema:object({handoffId:text,profileId:text},['handoffId']), annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}},
  {name:'workspace_task_report', description:'把实际阶段进度、结果或待处理问题记录回本机工作台。执行中用 running，关键步骤及时回报；阶段回报不释放任务。结束浏览器操作后先通过 workspace_task_browser 调用 release 再回报结果。不会标记网站任务完成，也不会发布到网站。', inputSchema:object({handoffId:text,status:{type:'string',enum:['running','needs_user','review','failed'],default:'review'},result:{type:'string',maxLength:6000},nextAction:{type:'string',maxLength:3000},evidence:{type:'string',maxLength:5000},threadId:text},['handoffId','result']), annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false}},
  {name:'workspace_task_browser', description:'仅在交接任务绑定的一个环境内调用现有 SATLOOT 浏览器工具。arguments 按对应工具填写，但不得传 profileId/projectId；从任务存档自动绑定。保留原有参数检查、项目限制、后台隔离及租约。任务结束用此包装调用 release。', inputSchema:object({handoffId:text,tool:{type:'string',enum:tools.map(tool => tool.name)},arguments:{type:'object',additionalProperties:true}},['handoffId','tool','arguments']), annotations:{readOnlyHint:false,destructiveHint:true,openWorldHint:true}},
  {name:'workspace_inventory', description:'仅本机所有者读取最近同步的工作台项目及任务摘要、最新阶段和原执行会话绑定。默认排除归档及合并项目；项目与每个项目的任务分别分页，返回同步时间和可能陈旧标记。不联网、不同步、不启动管理器或浏览器、不创建或派发任务。单任务连接不开放此工具。', inputSchema:object({projectId:text,includeArchived:{type:'boolean',default:false},limit:{type:'integer',minimum:1,maximum:100,default:20},offset:{type:'integer',minimum:0,maximum:1000000,default:0},taskLimit:{type:'integer',minimum:1,maximum:100,default:50},taskOffset:{type:'integer',minimum:0,maximum:1000000,default:0}},[]), annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}},
];
const scopeError = message => Object.assign(new Error(message), {code:'HANDOFF_SCOPE'});
const unwrap = value => {if (value?.ok === false) throw Object.assign(new Error(value.error || '交接任务读取失败'), {code:value.code || 'ACTION_FAILED'}); return value;};
function scopeWalletHints(value,handoffId){
  if(!value||typeof value!=='object'||Array.isArray(value))return value;
  const out={...value};
  for(const field of ['walletFlow','walletStep']){
    const hint=value[field]?.nextAction;
    if(!hint||!['read_page','perform'].includes(hint.tool)||!hint.arguments||typeof hint.arguments!=='object')continue;
    const {profileId,projectId,...args}=hint.arguments;
    out[field]={...value[field],nextAction:{tool:'workspace_task_browser',arguments:{handoffId,tool:hint.tool,arguments:args}}};
  }
  if(value.state&&typeof value.state==='object')out.state=scopeWalletHints(value.state,handoffId);
  return out;
}

export class WorkspaceTaskTools {
  constructor(file, {invoke,lifetime} = {}) {
    this.file = file;
    this.invoke = invoke || new BrowserTools(file).invoke;
    this.entries = new Map();
    this.generations = new Map();
    this.lifetime=lifetime;
  }
  async metadata(method, input) {
    const checked = validateMetadata(method, input);
    return unwrap(await this.invoke(['workspace-task','--owner'], {method,input:checked}, {callId:randomUUID(),tool:method === 'inventory' ? 'workspace_inventory' : method === 'get' ? 'workspace_task' : 'workspace_task_report'}));
  }
  async get(input) {
    const value = await this.metadata('get', input), record = value?.handoff;
    if (!record || record.id !== input.handoffId || typeof record.profileId !== 'string' || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(record.profileId) || typeof record.projectId !== 'string' || !record.projectId || record.projectId.length > 200)
      throw scopeError('交接任务的环境或项目记录无效');
    if (input.profileId !== undefined && input.profileId !== record.profileId) throw scopeError('交接任务与指定环境不匹配');
    return value;
  }
  entry(record, owner) {
    const key = owner + '|' + record.id;
    let entry = this.entries.get(key);
    if (entry) {
      if (entry.profileId !== record.profileId || entry.projectId !== record.projectId) throw scopeError('交接任务绑定已变化，请先结束原任务');
      return entry;
    }
    const runId = 'handoff-' + createHash('sha256').update(key).digest('hex').slice(0,48);
    const invoke = async (args, payload, meta) => {
      if (args[0] === 'list') {
        const result = unwrap(await this.invoke(args, payload, meta));
        const profile = (result.profiles || []).find(row => row.id === record.profileId);
        if (!profile || !(profile.projectIds || [profile.projectId]).includes(record.projectId)) throw scopeError('交接环境已不再绑定此项目');
        return {...result, profiles:[profile], projects:[record.projectId]};
      }
      const value = flag => args[args.indexOf(flag) + 1];
      if (!['agent','open','run','stop'].includes(args[0]) || !args.includes('--profile') || value('--profile') !== record.profileId || !args.includes('--project') || value('--project') !== record.projectId || args.includes('--owner') || args.includes('--handoff'))
        throw scopeError('浏览器操作超出交接任务范围');
      return this.invoke([...args,'--handoff',record.id], payload, meta);
    };
    entry = {owner,runId,profileId:record.profileId,projectId:record.projectId,runs:new Set(),bridge:new BrowserTools(this.file,{invoke,lifetime:this.lifetime,handoffId:record.id})};
    this.entries.set(key, entry);
    return entry;
  }
  async handle(name, input, owner) {
    if (name === 'workspace_inventory') return this.metadata('inventory', input);
    if (name === 'workspace_task') return {...await this.get(input), browserTools:tools.map(t=>({...t,inputSchema:{...t.inputSchema,properties:Object.fromEntries(Object.entries(t.inputSchema.properties||{}).filter(([key])=>!['profileId','projectId'].includes(key))),required:(t.inputSchema.required||[]).filter(key=>!['profileId','projectId'].includes(key))}}))};
    if (name === 'workspace_task_report') return this.metadata('report', input);
    if (name !== 'workspace_task_browser') throw Error('此工作台工具未注册');
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['handoffId','tool','arguments'].includes(key)) || !tools.some(tool => tool.name === input.tool)) throw Error('工作台浏览器工具参数不正确');
    checkHandoffId(input.handoffId);
    const args = input.arguments;
    if (!args || typeof args !== 'object' || Array.isArray(args) || Object.hasOwn(args,'profileId') || Object.hasOwn(args,'projectId')) throw scopeError('环境与项目由交接任务绑定，不能在 arguments 中覆盖');
    const generation = this.generations.get(owner) || 0;
    const record = (await this.get({handoffId:input.handoffId})).handoff;
    if ((this.generations.get(owner) || 0) !== generation) throw Error('任务已中断');
    const entry = this.entry(record, owner);
    const run = {id:entry.runId,projectId:record.projectId,mode:'workspaceWrite'};
    entry.runs.add(run);
    try {return scopeWalletHints(await entry.bridge.handle({namespace:'satloot_browser',tool:input.tool,arguments:input.tool === 'list_profiles' ? args : {...args,profileId:record.profileId}}, run),record.id);}
    finally {entry.runs.delete(run);}
  }
  async cancel(owner) {
    this.generations.set(owner, (this.generations.get(owner) || 0) + 1);
    await Promise.allSettled([...this.entries.values()].filter(entry => entry.owner === owner).map(entry => {for (const run of entry.runs) run.interrupted = true; return entry.bridge.cancel(entry.runId);}));
  }
  async cancelPending(owner) {
    this.generations.set(owner, (this.generations.get(owner) || 0) + 1);
    await Promise.allSettled([...this.entries.values()].filter(entry=>entry.owner===owner).map(entry=>{
      for(const run of entry.runs)run.interrupted=true;
      return entry.bridge.cancelPending(entry.runId);
    }));
  }
  async disconnect(owner) {
    await Promise.allSettled([...this.entries.values()].filter(entry=>entry.owner===owner).map(entry=>entry.bridge.disconnect(entry.runId)));
  }
}
