import React from 'react';
import defaults from '../app/fingerprint-defaults.json';
import hardwareCatalog from '../app/virtual-hardware-catalog.json';
import './fingerprint-options.css';

const choices = [
  ['canvas', '画布保护', '保护网页及关联子页面的常用画布、窗口离屏画布读出，原画面保持不变。'],
  ['webgl', 'WebGL 图像保护', '保护普通画布和窗口离屏画布的常用 3D 图像读出，保留显卡型号与绘图能力。'],
  ['audio', '音频保护', '对短离线音频计算结果做微小调整；普通实时播放保持原生。'],
];
const cpuChoices = [...new Set(hardwareCatalog.presets.map(p=>p.cpuThreads))].sort((a,b)=>a-b);
const memoryChoices = [...new Set(hardwareCatalog.presets.map(p=>p.memoryGiB))].sort((a,b)=>a-b);
export const supportsVirtualHardware = kernel => !!kernel?.available && Array.isArray(kernel.capabilities) && kernel.capabilities.includes('virtual-hardware-v1');

export default function FingerprintModeField({fingerprint, onChange, profileId, profileStatus, nativeKernel, template, generating=false, onGenerate, generationNotice}) {
  const retired = fingerprint?.mode === 'privacy';
  const mode = retired ? 'privacy' : ['protected','kernel'].includes(fingerprint?.mode) ? fingerprint.mode : 'native';
  const features = {...defaults.features, ...fingerprint?.features};
  const exceptions = fingerprint?.exceptions ?? (mode==='kernel' && !profileId ? [] : defaults.exceptions);
  const native = {cpuCap:8,memoryCapGiB:8,gpuIdentity:true,fontPack:'noto-basic-v1',screen:{width:1920,height:1080},...fingerprint?.native};
  const hardware = native.virtualHardware;
  const ready = supportsVirtualHardware(nativeKernel);
  const stopped = !profileId || profileStatus==='stopped';
  const hardwareDisabled = !ready || !stopped || generating;
  const exceptionsHelpId = React.useId();
  const gpu = hardwareCatalog.gpus.find(g=>g.id===hardware?.gpuId);
  const setNative = (key,value) => onChange({...fingerprint,native:{...native,[key]:value}});
  const setHardware = (key,value) => {
    if (!hardware) return;
    const next = {...hardware,version:1,[key]:value};
    onChange({...fingerprint,native:{...native,virtualHardware:next,cpuCap:next.cpuThreads,memoryCapGiB:next.memoryGiB,gpuIdentity:true}});
  };
  return <>
    <label className="field"><span>指纹保护</span><select aria-label="指纹保护" value={mode} disabled onChange={e => onChange({...fingerprint,mode:e.target.value,...(e.target.value==='kernel'&&!profileId&&fingerprint?.exceptions===undefined?{exceptions:[]}:{} )})}>
      <option value="native" disabled={template==='claude' || !!profileId && mode==='kernel'}>原生兼容 · Google Chrome</option>
      <option value="protected" disabled={template==='claude' || !!profileId && mode==='kernel'}>SATLOOT 指纹保护 · Chrome</option>
      <option value="kernel" disabled={!ready || !!profileId && mode!=='kernel'}>原生指纹 · SATLOOT{ready?'':'（准备中）'}</option>
      {retired && <option value="privacy">已移除的旧内核</option>}
    </select></label>
    {template==='claude'&&<p className="muted">CLAUDE 专用环境固定使用原生指纹、独立代理和 Claude 首页，不预装钱包。</p>}
    {!ready&&(!profileId||mode==='kernel'||template==='claude')&&<p className="fingerprint-pending" role="status">虚拟硬件内核准备中。完成验证后才能新建原生指纹或 CLAUDE 环境。</p>}
    {mode === 'kernel' && <>
      <section className="virtual-hardware" aria-label="虚拟硬件组合" aria-busy={generating}>
        <div className="virtual-hardware-heading"><div><h3>虚拟硬件组合</h3><p>保存后固定使用；重新打开和交给 Codex 使用同一组参数。</p></div><button type="button" disabled={hardwareDisabled} onClick={onGenerate}>{generating?'正在生成…':'一键随机生成'}</button></div>
        {hardware ? <>
          <p className="virtual-hardware-summary">{gpu?.label||'未识别的 GPU'} · {hardware.cpuThreads} 逻辑线程 · {hardware.memoryGiB} GiB · {native.screen?`${native.screen.width} × ${native.screen.height}`:'屏幕尺寸未设置'}</p>
          <fieldset disabled={hardwareDisabled} className="fingerprint-fieldset">
            <label className="field"><span>对外 GPU 名称</span><select aria-label="对外 GPU 名称" value={hardware.gpuId} onChange={e=>setHardware('gpuId',e.target.value)}>{!gpu&&<option value={hardware.gpuId}>当前型号不在可选清单中</option>}{hardwareCatalog.gpus.map(g=><option key={g.id} value={g.id}>{g.label}</option>)}</select></label>
            <div className="form-grid">
              <label className="field"><span>对外 CPU 逻辑线程</span><select aria-label="对外 CPU 逻辑线程" value={hardware.cpuThreads} onChange={e=>setHardware('cpuThreads',Number(e.target.value))}>{[...new Set([...cpuChoices,hardware.cpuThreads])].sort((a,b)=>a-b).map(n=><option key={n} value={n}>{n} 逻辑线程</option>)}</select></label>
              <label className="field"><span>对外内存</span><select aria-label="对外内存" value={hardware.memoryGiB} onChange={e=>setHardware('memoryGiB',Number(e.target.value))}>{[...new Set([...memoryChoices,hardware.memoryGiB])].sort((a,b)=>a-b).map(n=><option key={n} value={n}>{n} GiB</option>)}</select></label>
            </div>
            <div className="form-grid"><label className="field"><span>对外屏幕宽度</span><input aria-label="对外屏幕宽度" type="number" required min="320" max="16384" step="1" value={native.screen?.width??''} onChange={e=>setNative('screen',{...native.screen,width:Number(e.target.value)})}/></label><label className="field"><span>对外屏幕高度</span><input aria-label="对外屏幕高度" type="number" required min="320" max="16384" step="1" value={native.screen?.height??''} onChange={e=>setNative('screen',{...native.screen,height:Number(e.target.value)})}/></label></div>
          </fieldset>
        </> : <p className="muted">{generating?'正在为新环境生成随机硬件组合。':profileId?'此环境保留已有指纹配置。点击“一键随机生成”可更换为虚拟硬件组合。':'新建原生指纹默认生成随机硬件组合；如生成失败，可点击按钮重试。'}</p>}
        {generationNotice&&<p className="fingerprint-generation-notice" role="status">{generationNotice}</p>}
        {!stopped&&<p className="fingerprint-pending">请先关闭此环境，再修改或重新生成虚拟硬件。</p>}
        <small>这些是网页读取到的设备参数，不会更换真实显卡驱动、增加内存或改变电脑性能。随机生成会同时更换指纹种子和屏幕尺寸；保存并重新打开环境后生效。</small>
      </section>
      <label className="fingerprint-option"><input type="checkbox" disabled={generating} checked={!!native.fontPack} onChange={e=>setNative('fontPack',e.target.checked?'noto-basic-v1':null)}/><span><strong>固定字体集合</strong><small>网页只使用随内核提供的本地字体。字体外观可能改变；部分文字仍需网站自带字体。</small></span></label>
    </>}
    {['protected','kernel'].includes(mode) && <div className="fingerprint-options">
      {choices.map(([key,title,description]) => <label className="fingerprint-option" key={key}>
        <input type="checkbox" disabled={generating} checked={features[key]} onChange={e => onChange({...fingerprint,features:{...features,[key]:e.target.checked}})}/>
        <span><strong>{title}</strong><small>{mode==='kernel' && key==='canvas'?'由内核保护网页及 Worker 的常见画布像素和 PNG 读出。':mode==='kernel' && key==='webgl'?'由内核保护网页及 Worker 中常见 RGBA8 默认画面的像素读出。':description}</small></span>
      </label>)}
      {!Object.values(features).some(Boolean) && <p className="muted">当前没有开启画布、WebGL 或音频读出保护。</p>}
      <label className="field"><span>登录兼容例外</span><textarea aria-label="登录兼容例外" disabled={generating} rows={4} spellCheck={false} aria-describedby={exceptionsHelpId}
        value={Array.isArray(exceptions)?exceptions.join('\n'):exceptions}
        placeholder={mode==='kernel'?'默认不添加例外；需要时每行填写一个域名':''}
        onChange={e => onChange({...fingerprint,exceptions:e.target.value})}/></label>
      <small id={exceptionsHelpId}>{mode==='kernel'?'手动添加的域名及其子域名会停用画布图像、WebGL 图像、音频、GPU 身份和屏幕尺寸保护，网站可读取这些项目的原生值。CPU 逻辑线程、内存、字体集合和固定时区仍按环境配置。新环境默认无例外；已有环境的例外保留。':'每行一个域名，包含其子域名。这些网站不启用图像、音频保护，以减少登录冲突；可以自行添加或删除。'} 保存并重新打开环境后生效。</small>
    </div>}
    <div className="tip">
      {retired ? '此旧环境使用的内核已移除，不能用 Chrome 打开原数据。可保留归档或新建环境。' : mode==='kernel' ? <>
        <p>原生指纹使用同一内核处理手动浏览和后台任务。新环境独立保存登录与指纹数据。</p>
        <details><summary>保护范围</summary><p>已配置的虚拟硬件身份、固定时区、字体集合、屏幕尺寸，以及常见画布、WebGL 和短离线音频读出由内核处理。真实窗口、DPR、授权后的详细多屏信息、无法确认创建来源的沙箱页及部分高级图像和音频路径仍保持原生；这不等于完全模拟一台不同的电脑。</p></details>
      </> : mode === 'protected' ? <>
        <p>同一环境、同一网站的读出结果保持稳定，手动和后台使用同一保护模块。浏览器身份、Cookie 和钱包接口保持原生，登录兼容例外不注入保护。</p>
        <details><summary>已覆盖与尚未覆盖的范围</summary>
          <p className="muted">已覆盖：普通网页及可验证来源的关联空白页、内嵌页、Blob 子页面；常用画布像素、窗口 OffscreenCanvas、WebGL 图像及短离线音频读出。窗口离屏画布的图片导出目前覆盖 PNG。</p>
          <p className="muted">尚未覆盖：Worker 中的图像读出、CPU／内存、显卡型号、系统字体、屏幕参数及部分高级图像／音频路径。来源不明的沙箱页保持原生。这些参数尚未模拟，不能作为完整的设备指纹隔离使用。</p>
        </details>
      </> : '保持 Chrome 原生参数，不修改设备指纹。各环境的 Cookie、钱包和代理独立。'}
    </div>
  </>;
}
