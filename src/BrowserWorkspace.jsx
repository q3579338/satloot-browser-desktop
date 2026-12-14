import React,{useEffect,useState} from 'react';
import NativeBrowserSurface from './NativeBrowserSurface.jsx';
import BackgroundMonitor from './BackgroundMonitor.jsx';
import EnvironmentTaskProgress from './EnvironmentTaskProgress.jsx';
import TaskGroupsBar, {taskGroupState, taskGroupPausedByEnvironment} from './TaskGroupsBar.jsx';
import LocalFiles from './LocalFiles.jsx';
import SiteLoginControls from './SiteLoginControls.jsx';
import EnvironmentTabs from './EnvironmentTabs.jsx';
import QuickSites from './QuickSites.jsx';
import {WalletIdentityButton} from './WalletIdentity.jsx';
import {Plus,Workflow,Play,Square,Globe,ShieldCheck,ArrowLeftRight,ChevronDown} from 'lucide-react';
const api=(action,input={})=>window.satloot.call(action,input);
function TimezoneLaunchReview({profile,review,onRetry}){
 const [timezone,setTimezone]=useState(review.detectedTimezone||''),[working,setWorking]=useState(false),[error,setError]=useState('');
 const changed=review.reason==='changed';
 async function confirm(){
  setError('');const value=timezone.trim();
  if(!value){setError('请先核对代理所在地，并填写对应的 IANA 时区。');return;}
  try{new Intl.DateTimeFormat('en',{timeZone:value});}catch{setError('时区名称不正确，请填写 IANA 时区，例如 Asia/Tokyo。');return;}
  if(review.expiresAt&&new Date(review.expiresAt).getTime()<=Date.now()){setError('本次核对已过期，请重新检测代理后再确认。');return;}
  setWorking(true);
  try{await api('profile.timezone.confirmOpen',{id:profile.id,token:review.token,timezone:value});}catch(e){setError(e.message);}finally{setWorking(false);}
 }
 return <section className="timezone-launch-review" aria-labelledby="launch-timezone-title" aria-busy={working}>
  <span className="timezone-review-status">等待本人确认 · 环境尚未打开</span>
  <h2 id="launch-timezone-title">{changed?'代理出口时区发生变化':'打开前请核对代理时区'}</h2>
  <p>{changed?'检测到的时区与此环境已保存的时区不同。请核对所选代理，再确认要使用的时区。':review.detectedTimezone?'请核对本次检测到的代理出口时区，确认后再打开环境。':'本次未能确认代理出口时区。请核对代理所在地，填写对应时区后再打开。'}</p>
  <dl><div><dt>所选代理</dt><dd>{review.proxyLabel||profile.routeName||profile.proxy?.server||'当前所选代理'}</dd></div><div><dt>已保存时区</dt><dd>{review.from||profile.timezone||'尚未确认'}</dd></div><div><dt>本次检测</dt><dd>{review.detectedTimezone||'未能确认'}</dd></div></dl>
  <label className="field"><span>确认使用的 IANA 时区</span><input aria-label="确认使用的 IANA 时区" value={timezone} onChange={event=>setTimezone(event.target.value)} placeholder="例如 Asia/Tokyo" spellCheck={false} autoComplete="off" disabled={working}/><small>{review.detectedTimezone?'可按已核对的代理所在地修正。':'请输入你已核对的代理所在地对应时区。'}确认会保存此时区，手动浏览和 AI 后台使用相同值。</small></label>
  {error&&<p className="timezone-review-error" role="alert">{error}</p>}
  {profile.runtimeError&&<details><summary>本次未打开的原因</summary><p>{profile.runtimeError}</p></details>}
  <div className="timezone-review-actions"><button type="button" className="primary" disabled={working||!timezone.trim()} onClick={confirm}>{working?'正在确认并打开…':'确认此时区并打开'}</button><button type="button" disabled={working} onClick={onRetry}>重新检测代理</button></div>
  <small>只有你点击确认才会保存并打开。可先返回环境库调整代理，稍后继续。</small>
 </section>;
}
export default function BrowserWorkspace({data,selected,onSelect,onManage,onNew,onRoute,onExtensions,onWallet,onRecipe,onRun,onStop,onReleaseTask,onError,onWorkspace,onStartupMenu,suspended=false}){
 const profile=data.profiles.find(p=>p.id===selected);
 const [credentialDialog,setCredentialDialog]=useState(false);
 const [modeResult,setModeResult]=useState(null);
 const [panel,setPanel]=useState(false),[changing,setChanging]=useState(false),[opening,setOpening]=useState(false),[error,setError]=useState(''),[progress,setProgress]=useState(false);
 useEffect(()=>{setError('');setModeResult(null);},[selected]);
 if(!profile)return <div className="embedded-empty"><Globe size={40}/><h2>选择一个环境开始浏览</h2><button onClick={onManage}>返回环境库</button></div>;
 const engineName=profile.fingerprint?.mode==='kernel'?'SATLOOT · 原生指纹':profile.fingerprint?.mode==='protected'?'Chrome · 指纹保护':'Chrome';
 const background=profile.runtimeRole==='ai',transition=profile.transition,automation=profile.automationStatus,startup=profile.startupStatus;
 const shared=background&&profile.view?.runtime?.sharedView===true;
 // A replacement may publish sharedView before the lifecycle gate is released.
 // Do not attach its HWND until transition/startup ends: native.attach correctly
 // rejects mid-transition, and that rejected mount otherwise never retries.
 const human=background&&profile.humanControl?.active===true,needsRecovery=profile.humanControl?.phase==='uncertain';
 const allPaused=human&&profile.humanControl?.scoped!==true,scopedHuman=human&&!allPaused;
 const busy=changing||opening||!!transition||!!startup,live=profile.status==='running',tasks=automation?.tasks||[];
 const partiallyResumed=allPaused&&tasks.some(task=>!task.humanPaused&&task.status!=='paused'&&!taskGroupPausedByEnvironment(task,profile.humanControl));
 const timezone=profile.view?.runtime?.timezone;
 const review=profile.launchReview,isClaude=profile.template==='claude';
 async function open(p=profile){setError('');setOpening(true);try{await api('profile.open',{id:p.id});}catch(e){setError(e.message);}finally{setOpening(false);}}
 async function mode(role){const id=selected;setError('');setModeResult(null);setChanging(true);try{await api('runtime.'+role,{id});if(role==='manual')setModeResult({id,message:'已以真正手动模式启动此环境。请回到原网站重新发起登录，登录结果以网站提示为准。'});}catch(e){setModeResult({id,error:e.message||'切换未完成，请查看环境状态后重试。'});}finally{setChanging(false);}}
 async function humanControl(method,pageId){setError('');setChanging(true);try{await api('browser.human.'+method,shared?{id:selected}:{id:selected,pageId:pageId||automation?.tasks?.find(t=>['active','waiting_confirmation'].includes(t.status))?.pageId||profile.view?.activePageId});}catch(e){setError(e.message);}finally{setChanging(false);}}
 async function link(url){try{await api('browser.command',{id:selected,command:'link',value:{url}});}catch(e){setError(e.message);}}
 return <div className="browser-workspace native-workspace">
  <EnvironmentTabs profiles={data.profiles} selected={selected} mainProfileId={data.startupPreferences?.mainProfileId} onNew={onNew} onManage={onManage} onStartupMenu={onStartupMenu} onError={setError} onMove={input=>api('profile.move',input)} onSelect={async p=>{onSelect(p.id);if(p.status!=='running')await open(p);}}/>
  <p className="current-environment-hint" role="status">{data.controlContext?.busyEnvironments?.length ? "已有任务执行或等待处理，继续保留各自环境" : "未指定环境的新会话任务，默认在当前环境「"+profile.name+"」开始"}</p>
  <div className="native-control-bar">
   <span className={'runtime-chip '+(background&&!human?'background':'manual')}><ShieldCheck size={15}/>{startup?'正在准备环境':opening?'正在核对并打开':!live&&review?'等待时区确认':!live?'环境未运行':shared?(allPaused?partiallyResumed?'总开关暂停 · 部分已恢复':'全部 AI 已暂停':scopedHuman?'相关页面组已暂停':tasks.length||automation?.status==='running'?'AI 正在操作':'浏览器就绪'):background&&!human?'AI 后台执行':'手动 · '+engineName}</span>
   {background&&<button type="button" disabled={busy||!live} title={shared?(allPaused?'恢复此环境的 AI 总开关，单独暂停的任务组保持暂停':'暂停此环境的全部 AI 任务'):undefined} onClick={()=>humanControl((shared?allPaused:human||needsRecovery)?'end':'begin')}><ArrowLeftRight size={15}/>{shared?(allPaused?'继续全部':'暂停全部'):human?'交给 AI 继续':needsRecovery?'恢复 AI 连接':'接手操作'}</button>}
   {!background&&<button disabled={busy||!live} onClick={()=>mode('ai')}><ArrowLeftRight size={15}/>交给 Codex</button>}
   {shared&&<button aria-expanded={progress} onClick={()=>setProgress(!progress)}>任务进度</button>}
   <button aria-expanded={panel} onClick={()=>setPanel(!panel)}><Workflow size={15}/>流程<ChevronDown size={14}/></button>
   {!isClaude&&<button disabled={busy} onClick={()=>onExtensions(profile)}>管理扩展</button>}
   {onWallet&&!isClaude&&<WalletIdentityButton profile={profile} onClick={onWallet}/>}
   {isClaude&&<span className="claude-runtime-note">CLAUDE 专用 · 钱包和扩展停用</span>}
   {(!background||human)&&<QuickSites onWorkspace={onWorkspace} workspace={data.workspace} disabled={busy||!live} onOpen={link}/>}
   <button className="native-route" disabled={busy} onClick={()=>onRoute(profile)}><Globe size={13}/>{profile.routeName||profile.proxy.server||(profile.proxyMode==='direct'?'直连':'本机代理')}</button>
   <LocalFiles key={selected} profile={profile} compact/>
  </div>
  {live&&(timezone||profile.timezone)&&<div className="timezone-runtime" role="status">
   已保存时区：{profile.timezone} · {shared?'当前窗口使用固定时区':profile.fingerprint?.mode==='kernel'?(background?'AI 后台使用固定时区':'手动网页使用固定时区'):background?'AI 后台使用固定时区':'手动 Chrome 网页使用本机时区'}
  </div>}
  {error&&<div className="browser-error" role="alert">{error}<button onClick={()=>setError('')}>关闭提示</button></div>}
  {modeResult?.id===selected&&<div className={modeResult.error?'browser-error':'shared-browser-notice'} role={modeResult.error?'alert':'status'}>{modeResult.error||modeResult.message}<button type="button" onClick={()=>setModeResult(null)}>关闭提示</button></div>}
  <div className={'native-work-area '+(panel||shared&&progress?'with-panel':'')}>
   <section className="native-content" aria-label={background&&!human?'后台任务进度':'原生 '+engineName}>
    {!live&&!busy?review?<TimezoneLaunchReview key={profile.id+':'+review.token} profile={profile} review={review} onRetry={()=>open()}/>:<div className="embedded-empty"><h2>{profile.runtimeError||error?'环境尚未成功打开':'环境已保存并关闭'}</h2>{profile.runtimeError&&<p role="alert">{profile.runtimeError}</p>}<button onClick={()=>open()}>{profile.runtimeError||error?'重新打开':'打开'} {engineName}</button></div>:
     (!!transition||!!startup||busy&&!shared)?<div className="background-progress" role="status"><ArrowLeftRight size={34}/><h2>{startup?.label||(opening?'正在核对代理并打开环境':background?'正在暂停自动化并准备原生窗口':'正在保存环境并切换')}</h2><p>{opening?'正在核对所选代理。需要确认时区时会显示确认卡，确认前不会打开环境。':startup?isClaude?'正在准备 CLAUDE 专用环境，完成后打开 Claude 首页。':'首次准备扩展需要一些时间，完成后自动显示网页。你可以先使用其他环境。':background?'正在交接当前浏览器，页面和钱包状态保持。接手后可直接点击和输入；完成后点击“交给 AI 继续”。':'请等待原实例退出，环境和钱包继续使用原来的数据目录。'}</p></div>:
     shared?<div className="native-session">{profile.humanControl?.lastError&&<div className="shared-browser-notice" role="alert">{profile.humanControl.lastError}</div>}<NativeBrowserSurface engineName={engineName} profileId={selected} suspended={suspended||credentialDialog}/></div>:human?<div className="native-session"><EnvironmentTaskProgress profileId={selected} compact/><NativeBrowserSurface engineName={engineName} profileId={selected} suspended={suspended||credentialDialog}/></div>:background?<div className="background-progress">
      <h2>{profile.humanControl?.active?'正在原生隔离窗口中手动操作':automation?.status==='error'?'本机流程执行未完成':automation?.status==='done'?'本机流程已返回结果':automation?.status==='running'?'本机后台正在执行':'隔离后台已就绪'}</h2>
      <EnvironmentTaskProgress profileId={selected}/><BackgroundMonitor key={profile.id} profile={profile} suspended={suspended||credentialDialog} onControl={humanControl}/>
      <div className={'task-state '+(automation?.status||'ready')}><strong>{automation?.label||automation?.text||(automation?.status==='done'?'本轮流程已返回结果':'等待浏览器任务')}</strong>
       {tasks.map(t=><div className="background-task" key={t.id}><span>{t.name||'浏览器任务'} · {taskGroupState(t,taskGroupPausedByEnvironment(t,profile.humanControl)).label}{t.status==='queued'&&t.queuePosition?' · 第 '+t.queuePosition+' 位':''}</span><button onClick={()=>onReleaseTask(profile,t.id)}>{t.status==='queued'?'取消排队':'释放任务'}</button></div>)}
       {automation?.status==='running'&&!tasks.length&&<button onClick={()=>onStop(profile)}><Square size={13}/>停止流程</button>}
       {automation?.result?.output?.map((o,i)=><p key={i}>{o.label}：{o.text}</p>)}
      </div>
      <p className="native-handoff-note">点击“接手操作”即可在这里直接使用浏览器。完成后点击“交给 AI 继续”，AI 会重新读取当前页面，核对后续做。</p>
      <div className="background-pages">{profile.view?.pages?.slice(0,12).map(p=><div key={p.id}><Globe size={14}/>{p.title||'网页已打开'}</div>)}</div>
     </div>:<NativeBrowserSurface engineName={engineName} profileId={selected} suspended={suspended||credentialDialog}/>}
   </section>
   {(panel||shared&&progress)&&<aside className="native-workflows">{shared&&progress&&<><h3>当前任务进度</h3><TaskGroupsBar key={profile.id} profile={profile} disabled={busy||!live}/><EnvironmentTaskProgress profileId={selected}/>{!tasks.length&&<p>当前没有浏览器任务。最近结果会保留在上方任务记录中。</p>}</>}{panel&&<><h3>流程与执行</h3><button className="primary" onClick={()=>onRecipe(profile)}><Plus size={14}/>新建流程</button><button onClick={()=>onRecipe(profile,null,true)}>本机凭据</button>
    <section className="manual-login-entry" aria-label="真正手动登录">
     <h4>真正手动登录</h4>
     {background?<><p>暂停 AI 只会暂停操作，浏览器仍保持 AI 连接。</p><p>切换会先检查任务、下载和弹窗，再正常关闭并重开「{profile.name}」，保留此环境的配置和已保存的网站数据。</p><p>重开后请回到原网站重新发起登录；旧登录弹窗可能需要重新打开，登录结果以网站提示为准。</p><button type="button" disabled={busy||!live} onClick={()=>mode('manual')}>{changing?'正在正常交接…':'正常重开为手动登录'}</button></>:<p>{live&&profile.runtimeRole==='manual'?'当前已是真正手动模式，浏览器没有 AI 操作连接。请直接在原网站登录。':'打开环境后，可在这里查看手动登录方式。'}</p>}
    </section>
    {!isClaude&&<SiteLoginControls key={selected} profile={profile} onOpenChange={setCredentialDialog}/>}
    {profile.recipes.map(r=><div className="inline-recipe" key={r.id}><strong>{r.name}</strong><small>{r.steps.length} 步 · {r.enabled?'已启用':'未启用'}</small><div><button onClick={()=>onRecipe(profile,r)}>编辑</button><button disabled={!r.enabled||busy} onClick={()=>onRun(profile,r)}><Play size={13}/>后台运行</button></div></div>)}
    {!profile.recipes.length&&<p>还没有保存的流程。也可以直接与 Codex 交流安排任务。</p>}</>}
   </aside>}
  </div>
 </div>;
}
