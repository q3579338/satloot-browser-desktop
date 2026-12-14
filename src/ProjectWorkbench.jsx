import React, {useEffect, useId, useRef, useState} from 'react';
import {ArrowLeft, ArrowRight, Check, CheckCircle2, ChevronRight, Clock3, FileText, FolderOpen, Layers, Link2, LoaderCircle, Monitor, Pencil, Plus, RefreshCw, Search, Settings2, Unplug, Wifi, WifiOff, X} from 'lucide-react';
import {displayError} from './display-error.js';
import WorkspaceHandoff from './WorkspaceHandoff.jsx';
import WorkspaceTaskProgress from './WorkspaceTaskProgress.jsx';
import ProjectSignatureTrust from './ProjectSignatureTrust.jsx';
import './project-workbench.css';

const phases = {research:'研究中', preparing:'准备参与', active:'推进中', operating:'持续运行', paused:'已暂停', archived:'已归档'};
const taskStates = {todo:'待安排', doing:'进行中', waiting:'等待处理', review:'结果已记录', done:'已完成', paused:'已暂停', cancelled:'已取消'};
const runStates = {queued:'已排队', claimed:'本机已接收', running:'执行中', needs_attention:'需要处理', awaiting_review:'结果已返回', succeeded:'已确认完成', failed:'遇到问题', cancel_requested:'正在请求停止', cancelled:'已停止', connection_lost:'失联待核对'};
const resourceTypes = {node:'节点', service:'服务', account:'参与账号', tool:'工具', other:'其它'};
const resourceStates = {running:'观察到运行中', stopped:'观察到已停止', unknown:'待核实', historical:'历史观测'};
const sections = [['overview','当前情况'], ['tasks','任务'], ['updates','进度记录'], ['resources','资源'], ['sources','资料'], ['runs','执行记录']];
const snapshotKeys = ['projects','tasks','updates','milestones','resources','sources','attachments','devices','runs','requests','candidates'];
const emptySnapshot = () => Object.fromEntries(snapshotKeys.map(key => [key, []]));
const normalize = result => ({connection:result?.connection || {}, snapshot:{...emptySnapshot(), ...Object.fromEntries(snapshotKeys.map(key => [key, Array.isArray(result?.snapshot?.[key]) ? result.snapshot[key] : []]))}});
const api = async (action, input = {}) => {
  const result = await window.satloot.call(action, input);
  if (result?.ok === false) throw Object.assign(new Error(result.error || '操作未完成，请重试。'), {status:result.status});
  return result;
};
const date = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString('zh-CN', {timeZone:'Asia/Shanghai', year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hour12:false}) : '尚未记录';
const today = () => new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Shanghai', year:'numeric', month:'2-digit', day:'2-digit'}).format(new Date());
const linked = (profile, projectId) => (profile.linkedProjectIds || profile.projectIds || [profile.projectId]).includes(projectId);
const rowsFor = (data, key, projectId) => data[key].filter(row => row.projectId === projectId);
const newest = rows => [...rows].sort((a, b) => String(b.at || b.observedAt || b.createdAt || '').localeCompare(String(a.at || a.observedAt || a.createdAt || '')));
const safeUrl = value => { try {const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';} catch {return '';}};

function Button({children, primary = false, className = '', ...props}) {
  return <button type="button" className={`pw-button ${primary ? 'pw-primary' : ''} ${className}`} {...props}>{children}</button>;
}
function Badge({children, tone = ''}) {return <span className={`pw-badge ${tone}`}>{children}</span>;}
function Empty({title, children, action}) {return <div className="pw-empty"><FolderOpen size={27}/><h3>{title}</h3>{children && <p>{children}</p>}{action}</div>;}
function ErrorMessage({children}) {return children ? <div className="pw-error" role="alert">{children}</div> : null;}
function Field({label, children, hint}) {
  const id = useId();
  return <div className="pw-field"><label htmlFor={id}>{label}</label>{React.Children.map(children, child => React.isValidElement(child) && ['input','select','textarea'].includes(child.type) ? React.cloneElement(child, {id, 'aria-describedby':hint ? `${id}-hint` : undefined}) : child)}{hint && <small id={`${id}-hint`}>{hint}</small>}</div>;
}
function Dialog({title, onClose, busy, children}) {
  const ref = useRef(null);
  useEffect(() => {const node = ref.current; node.showModal(); return () => {if (node.open) node.close();};}, []);
  return <dialog ref={ref} className="pw-dialog" aria-label={title} onCancel={event => {event.preventDefault(); if (!busy) onClose();}}><div className="pw-dialog-heading"><h2>{title}</h2><Button aria-label="关闭窗口" onClick={onClose} disabled={busy}><X size={18}/></Button></div>{children}</dialog>;
}

function ConnectionForm({connection, onConnect, onDisconnect, onClose}) {
  const [form, setForm] = useState({url:connection.url || '', username:connection.username || '', password:''});
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const change = (key, value) => setForm(old => ({...old, [key]:value}));
  const submit = async event => {
    event.preventDefault(); if (busy) return;
    setBusy(true); setError('');
    try {await onConnect(form); setForm(old => ({...old, password:''})); onClose?.();}
    catch (error) {setError(displayError(error));}
    finally {setBusy(false);}
  };
  return <form className="pw-form" onSubmit={submit}>
    <p className="pw-form-intro">连接已有项目工作台，项目和进度直接显示在 SATLOOT。同步后，断网也能查看上次保存的内容。</p>
    <Field label="工作台地址"><input type="url" value={form.url} onChange={event => change('url', event.target.value)} placeholder="https://你的域名/workspace/" autoComplete="url" required maxLength={2000}/></Field>
    <Field label="工作台账号"><input value={form.username} onChange={event => change('username', event.target.value)} autoComplete="username" required maxLength={150}/></Field>
    <Field label="工作台密码"><input type="password" value={form.password} onChange={event => change('password', event.target.value)} autoComplete="current-password" required maxLength={256}/></Field>
    <ErrorMessage>{error}</ErrorMessage>
    <div className="pw-form-actions">{connection.configured && <Button disabled={busy} onClick={async () => {setBusy(true); setError(''); try {await onDisconnect(); onClose?.();} catch (error) {setError(displayError(error));} finally {setBusy(false);}}}><Unplug size={15}/>断开连接</Button>}{onClose && <Button disabled={busy} onClick={onClose}>返回</Button>}<button type="submit" className="pw-button pw-primary" disabled={busy}>{busy ? <LoaderCircle size={16} className="pw-spin"/> : <Link2 size={16}/>} {busy ? '正在连接…' : '连接并读取项目'}</button></div>
  </form>;
}

function ProjectFields({form, change}) {
  return <>
    <div className="pw-form-grid"><Field label="项目名称"><input value={form.name || ''} onChange={event => change('name', event.target.value)} required maxLength={150}/></Field><Field label="项目阶段"><select value={form.phase || 'research'} onChange={event => change('phase', event.target.value)}>{Object.entries(phases).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field></div>
    <Field label="项目目标"><textarea value={form.goal || ''} onChange={event => change('goal', event.target.value)} required maxLength={1000} placeholder="这个项目要完成什么？"/></Field>
    <Field label="当前情况"><textarea value={form.currentState || ''} onChange={event => change('currentState', event.target.value)} maxLength={3000} placeholder="已经完成什么，依据是什么？"/></Field>
    <Field label="下一步"><textarea value={form.nextAction || ''} onChange={event => change('nextAction', event.target.value)} maxLength={3000}/></Field>
    <Field label="阻碍或等待事项"><textarea value={form.blockers || ''} onChange={event => change('blockers', event.target.value)} maxLength={2000}/></Field>
    <div className="pw-form-grid"><Field label="实际记录日期"><input type="date" value={(form.observedAt || '').slice(0, 10)} onChange={event => change('observedAt', event.target.value)}/></Field><Field label="记录来源"><input value={form.source || ''} onChange={event => change('source', event.target.value)} maxLength={500}/></Field></div>
  </>;
}
function TaskFields({form, change}) {
  return <>
    <Field label="任务名称"><input value={form.title || ''} onChange={event => change('title', event.target.value)} required maxLength={300}/></Field>
    <Field label="本轮目标"><textarea value={form.goal || ''} onChange={event => change('goal', event.target.value)} maxLength={5000}/></Field>
    <Field label="完成条件"><textarea value={form.acceptance || ''} onChange={event => change('acceptance', event.target.value)} required maxLength={3000}/></Field>
    <div className="pw-form-grid pw-three"><Field label="任务状态"><select value={form.status || 'todo'} onChange={event => change('status', event.target.value)}>{Object.entries(taskStates).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field><Field label="优先级"><select value={form.priority || 'normal'} onChange={event => change('priority', event.target.value)}><option value="high">优先处理</option><option value="normal">普通</option><option value="low">稍后处理</option></select></Field><Field label="截止日期"><input type="date" value={form.due || ''} onChange={event => change('due', event.target.value)}/></Field></div>
    <Field label="补充说明"><textarea value={form.note || ''} onChange={event => change('note', event.target.value)} maxLength={5000}/></Field>
    <Field label="结果或完成依据" hint="标记为已完成时，需要填写实际结果。"><textarea value={form.evidence || ''} onChange={event => change('evidence', event.target.value)} required={form.status === 'done'} maxLength={5000}/></Field>
  </>;
}
function ResourceFields({form, change}) {
  return <>
    <Field label="资源名称"><input value={form.name || ''} onChange={event => change('name', event.target.value)} required maxLength={200}/></Field>
    <div className="pw-form-grid"><Field label="资源类型"><select value={form.type || 'node'} onChange={event => change('type', event.target.value)}>{Object.entries(resourceTypes).map(([value,label]) => <option value={value} key={value}>{label}</option>)}</select></Field><Field label="观测状态"><select value={form.status || 'unknown'} onChange={event => change('status', event.target.value)}>{Object.entries(resourceStates).map(([value,label]) => <option value={value} key={value}>{label}</option>)}</select></Field></div>
    <Field label="位置或设备别名"><input value={form.location || ''} onChange={event => change('location', event.target.value)} maxLength={200}/></Field>
    <Field label="公开地址或实例标识"><input value={form.identifier || ''} onChange={event => change('identifier', event.target.value)} maxLength={300}/></Field>
    <Field label="说明"><textarea value={form.note || ''} onChange={event => change('note', event.target.value)} maxLength={3000}/></Field>
    <div className="pw-form-grid"><Field label="实际观测日期"><input type="date" value={(form.observedAt || '').slice(0,10)} onChange={event => change('observedAt', event.target.value)}/></Field><Field label="观测来源"><input value={form.source || ''} onChange={event => change('source', event.target.value)} maxLength={500}/></Field></div>
  </>;
}
const editTitles = {projects:['新建项目','编辑项目'], tasks:['新建任务','编辑任务'], updates:['记录进度','记录进度'], resources:['登记资源','编辑资源'], sources:['添加资料','添加资料']};
function EditDialog({edit, save, refresh, close}) {
  const [form, setForm] = useState(() => ({source:'所有者记录', observedAt:today(), phase:'research', status:edit.action === 'resources' ? 'unknown' : 'todo', priority:'normal', acceptance:'保存实际结果、检查依据与下一步', type:'node', ...edit.value}));
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [conflict, setConflict] = useState(false), [latest, setLatest] = useState(null), [acceptLatest, setAcceptLatest] = useState(false);
  const change = (key, value) => setForm(old => ({...old, [key]:value}));
  const submit = async event => {
    event.preventDefault(); if (busy || (conflict && (!latest || !acceptLatest))) return;
    setBusy(true); setError('');
    try {await save(edit.action, {...form, ...(latest && acceptLatest ? {revision:latest.revision} : {})}); close();}
    catch (error) {const message = displayError(error); const isConflict = Number(error?.status) === 409 || Number(error?.code) === 409 || /409|版本|刚被修改|已被修改|记录已变化|记录已更新|内容已变化|记录发生/.test(message); setError(message); if (isConflict) {setConflict(true); setLatest(null); setAcceptLatest(false);}}
    finally {setBusy(false);}
  };
  return <Dialog title={editTitles[edit.action][form.id ? 1 : 0]} onClose={close} busy={busy}>
    <form className="pw-form" onSubmit={submit}>
      {edit.action === 'projects' && <ProjectFields form={form} change={change}/>}
      {edit.action === 'tasks' && <TaskFields form={form} change={change}/>}
      {edit.action === 'resources' && <ResourceFields form={form} change={change}/>}
      {edit.action === 'updates' && <Field label="本次进度"><textarea value={form.text || ''} onChange={event => change('text', event.target.value)} rows={7} required maxLength={6000} placeholder="记录实际结果、遇到的阻碍或下一步。"/></Field>}
      {edit.action === 'sources' && <><Field label="资料名称"><input value={form.title || ''} onChange={event => change('title', event.target.value)} required maxLength={300}/></Field><Field label="来源链接（可选）"><input type="url" value={form.url || ''} onChange={event => change('url', event.target.value)} placeholder="https://" maxLength={2000}/></Field><Field label="说明与依据"><textarea value={form.note || ''} onChange={event => change('note', event.target.value)} maxLength={5000}/></Field></>}
      <ErrorMessage>{error}</ErrorMessage>
      {conflict && <div className="pw-conflict"><strong>填写内容已保留</strong><p>这条记录在别处有了新修改。先读取最新记录，对照后再保存。</p><Button disabled={busy} onClick={async () => {setBusy(true); setError(''); try {const state = await refresh(); const record = state.snapshot[edit.action]?.find(row => row.id === form.id); if (!record) throw new Error('最新数据中没有这条记录，请保留当前内容并核对工作台。'); setLatest(record); setAcceptLatest(false);} catch (error) {setError(displayError(error));} finally {setBusy(false);}}}><RefreshCw size={14}/>读取最新记录</Button>{latest && <><details open><summary>网站最新内容</summary><dl>{Object.entries(latest).filter(([key,value]) => ['name','title','goal','currentState','nextAction','blockers','acceptance','status','priority','due','note','evidence','phase','source','observedAt'].includes(key) && typeof value === 'string' && value).map(([key,value]) => <React.Fragment key={key}><dt>{{name:'名称',title:'名称',goal:'目标',currentState:'当前情况',nextAction:'下一步',blockers:'阻碍',acceptance:'完成条件',status:'状态',priority:'优先级',due:'截止日期',note:'说明',evidence:'结果依据',phase:'项目阶段',source:'来源',observedAt:'记录日期'}[key]}</dt><dd>{key === 'status' ? taskStates[value] || resourceStates[value] || value : key === 'phase' ? phases[value] || value : value}</dd></React.Fragment>)}</dl></details><label className="pw-checkbox"><input type="checkbox" checked={acceptLatest} onChange={event => setAcceptLatest(event.target.checked)}/>我已对照最新记录，使用上方填写的内容保存</label></>}</div>}
      <div className="pw-form-actions"><Button onClick={close} disabled={busy}>返回</Button><button type="submit" className="pw-button pw-primary" disabled={busy || (conflict && (!latest || !acceptLatest))}>{busy ? <LoaderCircle size={16} className="pw-spin"/> : <Check size={16}/>} {busy ? '正在保存…' : form.id ? '保存修改' : edit.action === 'projects' ? '创建项目' : edit.action === 'tasks' ? '创建任务' : '保存记录'}</button></div>
    </form>
  </Dialog>;
}

function Overview({project, data}) {
  const milestones = rowsFor(data, 'milestones', project.id);
  const requests = rowsFor(data, 'requests', project.id).filter(row => ['pending','answered'].includes(row.status));
  return <div className="pw-stack"><section className="pw-card pw-overview"><span className="pw-eyebrow">当前情况</span><p>{project.currentState || '还没有记录当前情况。'}</p><div className="pw-next"><span>下一步</span><p>{project.nextAction || '编辑项目，明确下一步要做的事。'}</p></div>{project.blockers && <div className="pw-blocker"><Clock3 size={17}/><div><strong>阻碍或等待事项</strong><p>{project.blockers}</p></div></div>}<small>实际记录：{date(project.observedAt)} · {project.source || '未注明来源'}</small></section>
    {milestones.length > 0 && <section className="pw-card"><div className="pw-section-heading"><h3>项目里程碑</h3><Badge>{milestones.filter(row => row.done).length} / {milestones.length}</Badge></div><ol className="pw-milestones">{milestones.map(row => <li key={row.id}><span className={row.done ? 'complete' : ''}>{row.done ? <Check size={13}/> : null}</span><div><strong>{row.title}</strong><p>{row.evidence || '尚待推进'}</p></div></li>)}</ol></section>}
    {requests.length > 0 && <section className="pw-card"><div className="pw-section-heading"><h3>待处理记录</h3><Badge tone="warm">{requests.length}</Badge></div>{requests.map(row => <article className="pw-record" key={row.id}><Badge tone="warm">{row.status === 'answered' ? '等待本机接收' : '等待处理'}</Badge><p>{row.prompt || '执行端有一项请求待处理。'}</p><small>请在对应的 Codex 任务中处理。</small></article>)}</section>}
  </div>;
}
function Tasks({rows, edit, handoff}) {
  if (!rows.length) return <Empty title="还没有任务" action={<Button onClick={() => edit('tasks', {})}><Plus size={15}/>创建第一项任务</Button>}>写清目标和完成条件，进度更容易管理。</Empty>;
  return <div className="pw-stack">{rows.map(task => <article className="pw-card" key={task.id}><div className="pw-section-heading"><div><h3>{task.title}</h3>{task.projectSection&&<small className="pw-muted">{task.projectSection}</small>}</div><div className="pw-badges"><Badge tone={task.status === 'done' ? 'green' : task.status === 'waiting' ? 'warm' : ''}>任务：{taskStates[task.status] || task.status}</Badge>{task.priority === 'high' && <Badge tone="warm">优先</Badge>}</div></div>{task.goal && <p>{task.goal}</p>}<details className="pw-details"><summary>完成条件与依据</summary><dl><dt>完成条件</dt><dd>{task.acceptance || '尚未记录'}</dd>{task.evidence && <><dt>结果依据</dt><dd>{task.evidence}</dd></>}{task.note && <><dt>补充说明</dt><dd>{task.note}</dd></>}</dl></details><div className="pw-record-footer"><small>{task.due ? `截止：${task.due}` : '未设置截止日期'}</small><div className="pwh-task-actions"><Button onClick={() => edit('tasks', task)}><Pencil size={14}/>编辑任务</Button></div></div><WorkspaceTaskProgress task={task} onDispatch={() => handoff(task)}/></article>)}</div>;
}
function Updates({rows}) {
  return rows.length ? <section className="pw-card"><div className="pw-timeline">{newest(rows).map(row => <article key={row.id}><time>{date(row.at || row.createdAt)}</time><p>{row.text}</p><small>{row.source || '未注明来源'}</small></article>)}</div></section> : <Empty title="还没有进度记录">每次推进后，记下结果和下一步。</Empty>;
}
function Resources({rows, edit}) {
  return rows.length ? <div className="pw-stack">{rows.map(row => <article className="pw-card" key={row.id}><div className="pw-section-heading"><h3>{row.name}</h3><Badge tone={row.status === 'running' ? 'green' : ''}>{resourceStates[row.status] || row.status}</Badge></div><dl className="pw-values"><dt>类型</dt><dd>{resourceTypes[row.type] || row.type || '其它'}</dd>{row.location && <><dt>位置</dt><dd>{row.location}</dd></>}{row.identifier && <><dt>标识</dt><dd>{row.identifier}</dd></>}</dl>{row.note && <p>{row.note}</p>}<div className="pw-record-footer"><small>{date(row.observedAt)} · {row.source || '未注明来源'}</small><Button onClick={() => edit('resources', row)}><Pencil size={14}/>编辑资源</Button></div></article>)}</div> : <Empty title="还没有资源记录">可以登记节点、服务、参与账号和工具。</Empty>;
}
function Sources({rows, attachments}) {
  const [copied, setCopied] = useState('');
  const copy = async row => {try {await navigator.clipboard.writeText(safeUrl(row.url)); setCopied(row.id);} catch {setCopied(`failed-${row.id}`);}};
  return rows.length || attachments.length ? <div className="pw-stack">{rows.map(row => <article className="pw-card" key={row.id}><h3>{row.title}</h3>{row.note && <p>{row.note}</p>}{safeUrl(row.url) && <div className="pw-source-address"><input aria-label={`${row.title} 来源地址`} readOnly value={safeUrl(row.url)} onFocus={event => event.target.select()}/><Button onClick={() => copy(row)}>{copied === row.id ? '已复制' : '复制链接'}</Button></div>}{copied === `failed-${row.id}` && <p className="pw-muted">复制未成功，可选择上方地址手动复制。</p>}<small>{date(row.observedAt)} · {row.source || '未注明来源'}</small></article>)}{attachments.map(row => <article className="pw-card" key={row.id}><div className="pw-section-heading"><h3><FileText size={16}/>{row.name || row.title || '附件记录'}</h3><Badge>附件记录</Badge></div>{row.note && <p>{row.note}</p>}<small>{date(row.observedAt || row.createdAt)} · {row.source || '工作台资料'}</small></article>)}</div> : <Empty title="还没有项目资料">保存来源链接和说明，方便以后核对。</Empty>;
}
function Runs({rows, data}) {
  return rows.length ? <div className="pw-stack">{newest(rows).map(run => <article className="pw-card" key={run.id}><div className="pw-section-heading"><h3>{run.taskSnapshot?.title || data.tasks.find(task => task.id === run.taskId)?.title || '执行记录'}</h3><Badge tone={run.status === 'succeeded' ? 'green' : ['failed','needs_attention','connection_lost'].includes(run.status) ? 'warm' : ''}>{runStates[run.status] || run.status}</Badge></div><p>{run.taskSnapshot?.goal || run.taskSnapshot?.note || '按当时记录的任务目标执行。'}</p><div className="pw-run-meta"><span><Monitor size={14}/>{data.devices.find(device => device.id === run.deviceId)?.name || '本地设备'}</span><span>{run.mode === 'workspaceWrite' ? '项目目录内操作' : '只读检查'}</span><time>{date(run.createdAt)}</time></div>{run.result ? <details className="pw-details" open={['failed','needs_attention','connection_lost'].includes(run.status)}><summary>查看完整结果</summary><pre>{run.result}</pre></details> : <p className="pw-muted">{run.status === 'queued' ? '任务已在网站排队，等待执行端接收。' : '尚未返回执行结果。'}</p>}{run.review?.note && <p className="pw-review"><CheckCircle2 size={15}/>{run.review.note}</p>}<small>最近进度：{date(run.lastProgressAt || run.endedAt || run.updatedAt)}</small></article>)}</div> : <Empty title="还没有执行记录">已有任务的执行进度和结果同步后会出现在这里。</Empty>;
}

export default function ProjectWorkbench({profiles = [], onBrowse, onBind, onChanged}) {
  const [local, setLocal] = useState(() => normalize(null)), [loading, setLoading] = useState(true), [syncing, setSyncing] = useState(false);
  const [error, setError] = useState(''), [notice, setNotice] = useState(''), [selectedId, setSelectedId] = useState(''), [section, setSection] = useState('overview');
  const [query, setQuery] = useState(''), [phaseFilter, setPhaseFilter] = useState('current'), [connecting, setConnecting] = useState(false), [edit, setEdit] = useState(null), [binding, setBinding] = useState(''), [profileChoice, setProfileChoice] = useState('');
  const [handoffTask, setHandoffTask] = useState(null);
  const alive = useRef(true), sequence = useRef(0), operation = useRef(false), initializing = useRef(true), wakeLocal = useRef(null);
  const connection = local.connection, data = local.snapshot, selectedProject = data.projects.find(row => row.id === selectedId), project = selectedProject?.mergedInto ? data.projects.find(row=>row.id===selectedProject.mergedInto) : selectedProject;
  const apply = result => {const next = normalize(result),fingerprint=JSON.stringify(next); if (alive.current)setLocal(previous=>JSON.stringify(previous)===fingerprint?previous:next); return next;};
  const syncFailed = error => {const message = displayError(error); setError(message); setLocal(old => ({...old, connection:{...old.connection, online:false, stale:true, error:message, ...(Number(error?.status) === 401 ? {authenticated:false} : {})}}));};
  useEffect(() => {
    let active=true;alive.current = true; initializing.current=true; const current = ++sequence.current;
    (async () => {try {const stored = await api('workspace.local'); if (!alive.current || current !== sequence.current) return; apply(stored); setLoading(false); if (stored?.connection?.configured) {setSyncing(true); try {const result = await api('workspace.sync'); if (alive.current && current === sequence.current) apply(result);} catch (error) {if (alive.current && current === sequence.current) syncFailed(error);} finally {if (alive.current && current === sequence.current) setSyncing(false);}}} catch (error) {if (alive.current && current === sequence.current) {setError(displayError(error)); setLoading(false);}}finally{if(active&&alive.current){initializing.current=false;wakeLocal.current?.();}}})();
    return () => {active=false;alive.current = false; ++sequence.current;};
  }, []);
  useEffect(()=>{
    let active=true,timer=null,inflight=false,dirty=false,eventRevision=0,lastReadAt=0;
    const schedule=()=>{if(!active||!dirty||timer||inflight||initializing.current||operation.current)return;timer=setTimeout(readLocal,Math.max(120,500-(Date.now()-lastReadAt)));};
    async function readLocal(){
      timer=null;if(!active||!dirty||inflight||initializing.current||operation.current)return;
      dirty=false;inflight=true;lastReadAt=Date.now();const current=sequence.current,revision=eventRevision;
      try{const result=await api('workspace.local');if(active&&alive.current&&current===sequence.current&&revision===eventRevision&&!initializing.current&&!operation.current)apply(result);}
      catch(error){if(active&&alive.current&&current===sequence.current&&revision===eventRevision&&!operation.current)setError(displayError(error));}
      finally{inflight=false;schedule();}
    }
    const update=payload=>{if(payload?.scope!==undefined&&payload.scope!=='workspace')return;dirty=true;eventRevision++;schedule();};
    wakeLocal.current=schedule;const unsubscribe=window.satloot.onUpdate?.(update);
    return()=>{active=false;clearTimeout(timer);unsubscribe?.();if(wakeLocal.current===schedule)wakeLocal.current=null;};
  },[]);
  useEffect(() => {setProfileChoice('');}, [selectedId]);
  useEffect(() => {if (!notice) return; const timer = setTimeout(() => setNotice(''), 5500); return () => clearTimeout(timer);}, [notice]);
  const refresh = async () => {
    if (operation.current) throw new Error('正在保存，请稍后刷新。');
    const current = ++sequence.current; operation.current=true; setSyncing(true); setError('');
    try {const result = await api('workspace.sync'); const next = normalize(result); if (alive.current && current === sequence.current) apply(result); return next;}
    catch (error) {if (alive.current && current === sequence.current) syncFailed(error); throw error;}
    finally {if(current===sequence.current){operation.current=false;wakeLocal.current?.();if(alive.current)setSyncing(false);}}
  };
  const connect = async values => {const current = ++sequence.current; operation.current = true; setSyncing(true); try {const result = await api('workspace.connect', values); if (alive.current && current === sequence.current) {apply(result); const state = result.connection || {}; const synced = state.online && state.lastSyncedAt && !state.stale && !state.error; setError(state.error || ''); setNotice(synced ? '已连接，项目数据已同步' : state.authenticated ? (state.lastSyncedAt ? '已登录工作台，当前显示上次同步的记录' : '已登录工作台，项目数据尚未同步') : '工作台尚未连接成功'); onChanged?.();}} finally {if(current===sequence.current){operation.current=false;wakeLocal.current?.();if(alive.current)setSyncing(false);}}};
  const disconnect = async () => {const current = ++sequence.current; operation.current = true; setSyncing(true); try {const result = await api('workspace.disconnect'); if (alive.current && current === sequence.current) {apply(result); setError(''); setNotice('已断开工作台连接'); onChanged?.();}} finally {if(current===sequence.current){operation.current=false;wakeLocal.current?.();if(alive.current)setSyncing(false);}}};
  const save = async (action, body) => {
    if (operation.current) throw new Error('还有一项操作正在保存，请稍后重试。');
    const current = ++sequence.current; operation.current = true; setSyncing(false);
    try {const result = await api('workspace.mutate', {action, body}); if (alive.current && current === sequence.current) {apply(result); setError(''); setNotice(action === 'projects' ? '项目已保存' : action === 'tasks' ? '任务已保存' : '记录已保存'); if (action === 'projects' && result.result?.project?.id) setSelectedId(result.result.project.id); onChanged?.();} return result;}
    finally {if(current===sequence.current){operation.current=false;wakeLocal.current?.();}}
  };
  const openEdit = (action, value = {}) => setEdit({action, value:{...(project && action !== 'projects' ? {projectId:project.id} : {}), ...value}});
  const openProject = id => {setSelectedId(id); setSection('overview'); setError('');};
  const bind = async () => {
    const profile = profiles.find(row => row.id === profileChoice); if (!profile || !project || !onBind || binding) return;
    setBinding(profile.id); setError('');
    try {await onBind(profile, project); setProfileChoice(''); setNotice(`已关联环境「${profile.name}」`); onChanged?.();} catch (error) {setError(displayError(error));} finally {setBinding('');}
  };
  const browse = async profile => {try {await onBrowse?.(profile);} catch (error) {setError(displayError(error));}};
  const selectedProfiles = project ? profiles.filter(profile => linked(profile, project.id)) : [];
  const availableProfiles = project ? profiles.filter(profile => !linked(profile, project.id)) : [];
  const filtered = data.projects.filter(row => !row.mergedInto && (phaseFilter === 'all' || (phaseFilter === 'current' ? row.phase !== 'archived' : row.phase === phaseFilter)) && [row.name, row.goal, row.currentState, row.nextAction].some(value => String(value || '').toLowerCase().includes(query.toLowerCase().trim())));
  const hasCache = data.projects.length > 0 || !!connection.lastSyncedAt;
  const unconfigured = !connection.configured;
  const offline = connection.configured && !connection.online && !syncing;
  const loginExpired = offline && connection.authenticated === false;
  return <div className="project-workbench">
    <div className="pw-heading"><div><span className="pw-eyebrow">SATLOOT WORKSPACE</span><h1>项目工作台</h1><p>项目、环境与进度，在本机一起管理。</p></div><div className="pw-heading-actions"><Button aria-label="工作台连接设置" onClick={() => setConnecting(true)} disabled={syncing}><Settings2 size={16}/><span>连接设置</span></Button>{connection.configured && <Button onClick={() => refresh().catch(() => {})} disabled={syncing}><RefreshCw size={16} className={syncing ? 'pw-spin' : ''}/>{syncing ? '正在同步' : '刷新数据'}</Button>}</div></div>
    <div className={`pw-connection ${offline ? 'offline' : ''}`} role="status"><span className="pw-connection-state">{syncing ? <LoaderCircle size={15} className="pw-spin"/> : connection.online ? <Wifi size={15}/> : <WifiOff size={15}/>}<strong>{loading ? '读取本机记录…' : syncing ? '正在同步网站数据' : connection.online ? (connection.stale ? '已连接 · 记录待刷新' : '已连接工作台') : loginExpired ? (hasCache ? '登录已过期 · 显示本机记录' : '连接已失效 · 请重新登录') : connection.configured ? (hasCache ? '离线 · 显示本机记录' : connection.authenticated ? '已登录 · 等待同步项目' : '连接已失效 · 请重新登录') : hasCache ? '已断开 · 显示本机记录' : '尚未连接'}</strong></span><span>上次同步：{date(connection.lastSyncedAt)}</span>{connection.username && <span className="pw-connection-user">{connection.username}</span>}{loginExpired && <Button onClick={() => setConnecting(true)}><Link2 size={15}/>重新登录</Button>}</div>
    <ErrorMessage>{error || (offline ? connection.error : '')}</ErrorMessage>
    {notice && <div className="pw-notice" role="status"><CheckCircle2 size={16}/>{notice}</div>}
    {loading ? <div className="pw-loading"><LoaderCircle size={24} className="pw-spin"/><p>正在读取本机项目记录…</p></div> : unconfigured && !hasCache ? <section className="pw-connect-card"><div className="pw-connect-title"><span><Layers size={27}/></span><div><h2>把已有项目接进来</h2><p>连接一次，直接在这里查看和管理。</p></div></div><ConnectionForm connection={connection} onConnect={connect} onDisconnect={disconnect}/></section> : <>
      {unconfigured && <div className="pw-cache-note"><p>当前显示上次同步的本机记录。重新连接后可以刷新和保存修改。</p><Button onClick={() => setConnecting(true)}><Link2 size={15}/>重新连接</Button></div>}
      {!project ? <>
        <div className="pw-summary"><div><Layers size={18}/><span>项目<strong>{data.projects.filter(row => row.phase !== 'archived').length}</strong></span></div><div><Clock3 size={18}/><span>待推进任务<strong>{data.tasks.filter(row => !['done','cancelled'].includes(row.status)).length}</strong></span></div><div><CheckCircle2 size={18}/><span>已完成任务<strong>{data.tasks.filter(row => row.status === 'done').length}</strong></span></div></div>
        <div className="pw-list-tools"><label className="pw-search"><Search size={17}/><input aria-label="搜索项目" value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索项目、目标或下一步"/></label><select aria-label="筛选项目阶段" value={phaseFilter} onChange={event => setPhaseFilter(event.target.value)}><option value="current">当前项目</option><option value="all">全部项目</option>{Object.entries(phases).map(([value,label]) => <option value={value} key={value}>{label}</option>)}</select><Button primary onClick={() => openEdit('projects')} disabled={unconfigured}><Plus size={16}/>新建项目</Button></div>
        <div className="pw-project-grid">{filtered.map(row => {const tasks = rowsFor(data, 'tasks', row.id), done = tasks.filter(task => task.status === 'done').length; return <article className="pw-project-card" key={row.id}><div className="pw-project-top"><span className="pw-project-mark">{row.name?.slice(0,1) || '项'}</span><Badge tone={row.phase === 'operating' ? 'green' : row.phase === 'paused' ? 'warm' : ''}>{phases[row.phase] || row.phase}</Badge></div><h2>{row.name}</h2><p className="pw-project-goal">{row.goal || '尚未记录项目目标'}</p><dl><dt>当前</dt><dd>{row.currentState || '尚未记录'}</dd><dt>下一步</dt><dd>{row.nextAction || '进入项目，明确下一步'}</dd></dl><div className="pw-project-bottom"><span>{tasks.length ? `${done} / ${tasks.length} 项任务完成` : '尚未创建任务'}</span><Button onClick={() => openProject(row.id)}>进入项目<ArrowRight size={14}/></Button></div></article>;})}</div>
        {!filtered.length && <Empty title={data.projects.length ? '没有匹配的项目' : '还没有项目'}>{data.projects.length ? '换一个关键词，或选择其它项目阶段。' : '新建第一个项目，记录目标与下一步。'}</Empty>}
        {data.candidates.length > 0 && <p className="pw-bottom-note">已同步 {data.candidates.length} 条候选项目线索；正式项目显示在上方。</p>}
      </> : <>
        <div className="pw-detail-heading"><div><Button className="pw-back" onClick={() => setSelectedId('')}><ArrowLeft size={15}/>全部项目</Button><div className="pw-project-title"><h2>{project.name}</h2><Badge>{phases[project.phase] || project.phase}</Badge></div><p>{project.goal}</p></div><Button disabled={unconfigured} onClick={() => openEdit('projects', project)}><Pencil size={15}/>编辑项目</Button></div>
        <div className="pw-detail-layout"><div className="pw-detail-main"><div className="pw-tabs" role="tablist" aria-label="项目内容">{sections.map(([value,label]) => <button type="button" role="tab" aria-selected={section === value} key={value} className={section === value ? 'active' : ''} onClick={() => setSection(value)}>{label}{['tasks','runs'].includes(value) && <span>{rowsFor(data, value, project.id).length}</span>}</button>)}</div>
          <div role="tabpanel" aria-label={sections.find(([value]) => value === section)?.[1]}>
            {section !== 'overview' && section !== 'runs' && <div className="pw-tab-actions"><Button disabled={unconfigured} onClick={() => openEdit(section)}><Plus size={15}/>{{tasks:'新建任务', updates:'记录进度', resources:'登记资源', sources:'添加资料'}[section]}</Button></div>}
            {section === 'overview' && <Overview project={project} data={data}/>}
            {section === 'tasks' && <Tasks rows={rowsFor(data, 'tasks', project.id)} edit={unconfigured ? () => setConnecting(true) : openEdit} handoff={task => setHandoffTask({task, project})}/>}
            {section === 'updates' && <Updates rows={rowsFor(data, 'updates', project.id)}/>}
            {section === 'resources' && <Resources rows={rowsFor(data, 'resources', project.id)} edit={unconfigured ? () => setConnecting(true) : openEdit}/>}
            {section === 'sources' && <Sources rows={rowsFor(data, 'sources', project.id)} attachments={rowsFor(data, 'attachments', project.id)}/>}
            {section === 'runs' && <Runs rows={rowsFor(data, 'runs', project.id)} data={data}/>}
          </div></div><aside className="pw-project-aside"><ProjectSignatureTrust key={project.id} projectId={project.id}/><section className="pw-card"><h3><Monitor size={16}/>关联浏览器环境</h3>{selectedProfiles.length ? <div className="pw-profile-list">{selectedProfiles.map(profile => <div key={profile.id}><span><i className={profile.status === 'running' ? 'online' : ''}/>{profile.name}</span><Button aria-label={`打开环境 ${profile.name}`} onClick={() => browse(profile)} disabled={!onBrowse || profile.status === 'busy'}>打开<ChevronRight size={14}/></Button></div>)}</div> : <p className="pw-muted">还没有关联环境。</p>}{availableProfiles.length > 0 && onBind && <div className="pw-bind"><label htmlFor="pw-bind-profile">关联已有环境</label><select id="pw-bind-profile" value={profileChoice} onChange={event => setProfileChoice(event.target.value)} disabled={!!binding}><option value="">选择浏览器环境</option>{availableProfiles.map(profile => <option key={profile.id} value={profile.id}>{profile.name}</option>)}</select><Button onClick={bind} disabled={!profileChoice || !!binding}><Link2 size={14}/>{binding ? '正在关联…' : '关联此项目'}</Button></div>}{!profiles.length && <p className="pw-muted">先在环境首页创建浏览器环境。</p>}</section><section className="pw-card pw-aside-meta"><h3>项目记录</h3><dl><dt>实际记录日期</dt><dd>{date(project.observedAt)}</dd><dt>来源</dt><dd>{project.source || '尚未注明'}</dd><dt>工作区</dt><dd>{project.workspaceAlias || '尚未设置'}</dd></dl><Button disabled={unconfigured} onClick={() => openEdit('updates')}><Plus size={14}/>记录本次进度</Button></section></aside></div>
      </>}
    </>}
    {connecting && <Dialog title="工作台连接" onClose={() => setConnecting(false)} busy={syncing}><ConnectionForm connection={connection} onConnect={connect} onDisconnect={disconnect} onClose={() => setConnecting(false)}/></Dialog>}
    {edit && <EditDialog key={`${edit.action}-${edit.value.id || 'new'}`} edit={edit} save={save} refresh={refresh} close={() => setEdit(null)}/>}
    {handoffTask && <WorkspaceHandoff task={handoffTask.task} project={handoffTask.project} profiles={profiles} onClose={() => setHandoffTask(null)} onChanged={onChanged}/>}
  </div>;
}
