import React, {useEffect, useId, useRef, useState} from 'react';
import {ArrowUpRight, Copy, LoaderCircle, Monitor, X} from 'lucide-react';
import {displayError} from './display-error.js';
import './workspace-handoff.css';
import GrokTaskProgress from './GrokTaskProgress.jsx';
import ProjectConversationSelector from './ProjectConversationSelector.jsx';

async function call(action, input) {
  const result = await window.satloot.call(action, input);
  if (result?.ok === false) throw Object.assign(new Error(result.error || '操作未完成，请重试。'), {status:result.status});
  return result;
}

const isLinked = (profile, projectId) => (profile.linkedProjectIds || profile.projectIds || [profile.projectId]).includes(projectId);

export function HandoffButton({onClick}) {
  return <button type="button" className="pw-button pw-primary" onClick={onClick}><ArrowUpRight size={14}/>派发任务</button>;
}

export default function WorkspaceHandoff({task, project, profiles, onClose, onChanged}) {
  const dialog = useRef(null), alive = useRef(true), inFlight = useRef(false);
  const profileLabel = useId(), instructionLabel = useId();
  const [profileId, setProfileId] = useState(() => (profiles.find(profile => isLinked(profile, project.id)) || profiles[0])?.id || '');
  const [client,setClient]=useState('codex');
  const [conversationChoice,setConversationChoice]=useState('project');
  const [instruction, setInstruction] = useState(''), [phase, setPhase] = useState('idle');
  const [handoff, setHandoff] = useState(null), [openResult, setOpenResult] = useState(null), [error, setError] = useState(''), [copyNotice, setCopyNotice] = useState('');
  const profile = profiles.find(row => row.id === profileId);
  const busy = phase === 'preparing' || phase === 'opening';
  const confirmed = openResult?.confirmed === true;
  const accepted = openResult?.accepted === true;
  const automatic=client!=='codex',clientName=client==='grok'?'Grok Build':'WorkBuddy';
  const requested = openResult?.requested === true;

  useEffect(() => {
    alive.current = true;
    const node = dialog.current;
    node.showModal();
    return () => {alive.current = false; if (node.open) node.close();};
  }, []);
  useEffect(()=>{if(client==='grok'&&accepted&&dialog.current)dialog.current.scrollTop=0;},[client,accepted]);

  const close = () => {
    alive.current = false;
    if (dialog.current?.open) dialog.current.close();
    onClose();
  };
  const clearPrepared = () => {setHandoff(null); setOpenResult(null); setError(''); setCopyNotice('');};
  const open = async event => {
    event.preventDefault();
    if (!alive.current || inFlight.current || !profile) return;
    inFlight.current = true; setError(''); setCopyNotice(''); setOpenResult(null);
    try {
      let prepared = handoff;
      if (!prepared) {
        setPhase('preparing');
        const conversation=client!=='codex'?{}:conversationChoice.startsWith('thread:')?{conversationMode:'existing',conversationThreadId:conversationChoice.slice(7)}:{conversationMode:conversationChoice};
        const response = await call('workspace.handoff.prepare', {taskId:task.id, taskRevision:task.revision, projectId:project.id, profileId, instruction:instruction.trim(),client,...conversation});
        if (!alive.current) return;
        prepared = response?.handoff;
        if (!prepared?.id) throw new Error('任务准备结果不完整，请重试。');
        setHandoff(prepared);
        Promise.resolve().then(() => {if (alive.current) return onChanged?.();}).catch(() => {});
      }
      setPhase('opening');
      if(client==='codex'&&prepared.threadId){try{await navigator.clipboard.writeText(prepared.prompt);setCopyNotice('本次任务说明已复制。进入所选会话后粘贴并发送。');}catch{setCopyNotice('未能复制任务说明，请从下方任务内容手动复制到所选会话。');}}
      const response = await call('workspace.handoff.open', {handoffId:prepared.id});
      if (!alive.current) return;
      setOpenResult(response || {});
      if (response?.handoff) setHandoff(old => ({...old, ...response.handoff}));
    } catch (error) {
      if (alive.current) setError(displayError(error));
    } finally {
      inFlight.current = false;
      if (alive.current) setPhase('idle');
    }
  };

  const copyPrompt = async () => {
    try {await navigator.clipboard.writeText(handoff.prompt); if (alive.current) setCopyNotice('任务内容已复制，可粘贴到 Codex 对话中继续。');}
    catch {if (alive.current) setCopyNotice('复制未成功，可展开下方任务内容，选择文字手动复制。');}
  };

  return <dialog ref={dialog} className="pw-dialog pwh-dialog" aria-label="派发任务" onCancel={event => {event.preventDefault(); close();}}>
    <div className="pw-dialog-heading"><h2>派发任务</h2><button type="button" className="pw-button" aria-label="关闭窗口" onClick={close}><X size={18}/></button></div>
    <form className="pw-form" onSubmit={open}>
      <div className="pwh-task"><span>{project.name}</span><h3>{task.title}</h3>{task.goal && <p>{task.goal}</p>}</div>
      {!(client==='grok'&&accepted)&&<><p className="pw-form-intro">发送前在本机加密保存任务、项目与环境快照。回报的执行进度与结果会保留，可再交给 Codex 查看或续做。</p><div className="pw-field"><label>交给谁处理<select aria-label="任务执行客户端" value={client} disabled={busy||!!handoff} onChange={event=>{setClient(event.target.value);clearPrepared();}}><option value="codex">Codex · 打开对话后发送</option><option value="workbuddy">WorkBuddy · 派发到本机助理</option><option value="grok">Grok Build · 本机后台执行</option></select></label></div>
      <div className="pw-field"><label htmlFor={profileLabel}><Monitor size={14}/>使用哪个浏览器环境</label><select id={profileLabel} value={profileId} onChange={event => {setProfileId(event.target.value); clearPrepared();}} disabled={busy || !!handoff || !profiles.length} required>
        {!profiles.length && <option value="">还没有浏览器环境</option>}
        {profiles.map(row => <option key={row.id} value={row.id}>{row.name}{isLinked(row, project.id) ? ' · 已关联此项目' : ''}</option>)}
      </select><small>{profiles.length ? '选中环境会关联此项目，供选定的 AI 客户端在隔离后台使用。' : '请先在环境首页创建浏览器环境，再回来选择。'}</small></div>
      {client==='codex'&&<ProjectConversationSelector projectId={project.id} value={conversationChoice} onChange={choice=>{setConversationChoice(choice);clearPrepared();}} disabled={busy||!!handoff}/>}
      <div className="pw-field"><label htmlFor={instructionLabel}>补充要求（可选）</label><textarea id={instructionLabel} value={instruction} onChange={event => {setInstruction(event.target.value); clearPrepared();}} disabled={busy || !!handoff} rows={4} maxLength={3000} placeholder="例如：先读取当前进度，再继续；遇到账号验证时在所选项目会话中告诉我。"/></div></>}
      {error && <div className="pw-error" role="alert">{error}</div>}
      {busy && <div className="pwh-state" role="status"><LoaderCircle size={16} className="pw-spin"/>{phase==='preparing'?'正在保存任务与环境快照…':automatic?'正在派发给 '+clientName+'…关闭此窗口不会撤回已发出的请求。':'正在请求打开 Codex 对话…已发出的打开请求仍可能完成。'}</div>}
      {!busy && handoff && <div className="pwh-state" role="status"><div><strong>{automatic?(accepted?clientName+' 已接收任务':'任务已留档，等待派发'):confirmed ? 'Codex 对话已打开' : requested ? '已请求打开 Codex' : '任务内容已准备'}</strong><p>{automatic?(accepted?(client==='grok'?'下方显示实时执行进度；返回工作台后也可在 AI 控制的任务记录查看。':'任务已进入执行队列，执行进度以回报记录为准，尚不能认定完成。'):'任务尚未确认送达；请查看提示。发送结果不明时不要直接重复派发。'):requested ? handoff.threadId?'已选择「'+(handoff.conversationTitle||'项目会话')+'」。请在那里粘贴任务说明并发送，打开会话本身不代表任务已发送。':'任务内容会填入新会话输入框，点击发送后开始。进度在新会话沟通。' : confirmed ? '请在所选项目会话继续。此处尚未收到任务执行结果。' : openResult ? '尚未确认 Codex 对话已打开。可以重试打开，或复制任务内容到 Codex。' : '可以重试打开 Codex，已选择的环境和补充要求仍然保留。'}</p></div></div>}
      {client==='grok'&&accepted&&handoff&&<GrokTaskProgress key={handoff.id} handoff={{...handoff,status:handoff.status==='prepared'?'grok_queued':handoff.status}}/>}
      {handoff?.prompt && <div className="pwh-prompt"><button type="button" className="pw-button" onClick={copyPrompt} disabled={busy}><Copy size={14}/>复制任务内容</button>{copyNotice && <p role="status">{copyNotice}</p>}<details><summary>查看任务内容</summary><textarea aria-label="交给 Codex 的任务内容" value={handoff.prompt} readOnly rows={8} onFocus={event => event.target.select()}/></details></div>}
      <div className="pw-form-actions"><button type="button" className="pw-button" onClick={close}>{handoff ? '返回工作台' : '返回'}</button><button type="submit" className="pw-button pw-primary" disabled={busy || !profile || (automatic&&accepted)}>{busy ? <LoaderCircle size={15} className="pw-spin"/> : <ArrowUpRight size={15}/>} {busy ? '请稍候…' : automatic?(accepted?'已发送':'派发给 '+clientName):handoff ? (confirmed || requested ? '再次打开 Codex' : '重试打开 Codex') : '打开 Codex 对话'}</button></div>
    </form>
  </dialog>;
}
