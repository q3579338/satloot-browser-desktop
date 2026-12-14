import React, {useEffect, useRef, useState} from 'react';
import {Check, Copy, LoaderCircle, RefreshCw, Search, Trash2, Wallet, X} from 'lucide-react';
import {displayError} from './display-error.js';
import './wallet-identity.css';

const sourceName = value => value === 'site-report' ? '已连接网页报告' : '手动登记';
const checkedAt = value => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString('zh-CN', {timeZone:'Asia/Shanghai',hour12:false}) : '尚未核对';
const emptyForm = () => ({address:'',chain:'',label:''});
const formFor = identity => ({address:identity?.address || '',chain:identity?.chain || '',label:identity?.label || ''});
const api = async (action, input) => {
  const result = await window.satloot.call(action, input);
  if (result?.ok === false) throw new Error(result.error || '操作未完成，请重试。');
  if (result?.profileId && result.profileId !== input.profileId) throw new Error('返回的环境不匹配，请关闭后重新打开钱包登记。');
  return result;
};
const identityFrom = result => {
  if (!result || !Object.prototype.hasOwnProperty.call(result, 'identity') || (result.identity !== null && typeof result.identity?.address !== 'string')) throw new Error('钱包登记暂未读取完整，请重新读取。');
  return result.identity;
};

export function WalletIdentityButton({profile, onClick, ...props}) {
  return <button type="button" className="wallet-identity-entry" aria-label={`${profile.name} 的钱包地址`} title="查看或登记这个环境的主钱包地址" onClick={() => onClick(profile)} {...props}><Wallet size={15}/><span>钱包地址</span></button>;
}

export default function WalletIdentity({profile, onClose, onChanged}) {
  const dialog = useRef(null), alive = useRef(true), locked = useRef(false);
  const [identity, setIdentity] = useState(null), [form, setForm] = useState(emptyForm);
  const [loading, setLoading] = useState(true), [loaded, setLoaded] = useState(false), [busy, setBusy] = useState('');
  const [error, setError] = useState(''), [notice, setNotice] = useState(''), [confirmClear, setConfirmClear] = useState(false);
  const [candidates, setCandidates] = useState([]), [readMessage, setReadMessage] = useState(''), [chosen, setChosen] = useState(null);
  const profileId = profile.id;
  const load = async () => {
    if (locked.current) return;
    locked.current = true; setLoading(true); setError('');
    try {
      const result = await api('wallet.identity.get', {profileId});
      const record = identityFrom(result);
      if (alive.current) {setIdentity(record); setForm(formFor(record)); setChosen(null); setLoaded(true);}
    } catch (error) {if (alive.current) setError(displayError(error));}
    finally {locked.current = false; if (alive.current) setLoading(false);}
  };
  useEffect(() => {
    alive.current = true;
    dialog.current.showModal();
    load();
    return () => {alive.current = false; if (dialog.current?.open) dialog.current.close();};
  }, [profileId]);
  const change = (key, value) => {
    setForm(old => ({...old, [key]:value})); setNotice(''); setConfirmClear(false);
    if (key === 'address' || key === 'chain') setChosen(null);
  };
  const read = async () => {
    if (locked.current) return;
    locked.current = true; setBusy('read'); setError(''); setNotice(''); setCandidates([]); setReadMessage('');
    try {
      const result = await api('wallet.identity.read', {profileId});
      if (alive.current) {
        const rows = Array.isArray(result?.candidates) ? result.candidates.filter(row => typeof row?.address === 'string' && row.address) : [];
        setCandidates(rows);
        setReadMessage(result?.message || (rows.length ? '请核对候选地址，填入后再保存。' : '当前没有可读取的已连接地址，可以直接手动登记。'));
      }
    } catch (error) {if (alive.current) setError(displayError(error));}
    finally {locked.current = false; if (alive.current) setBusy('');}
  };
  const save = async event => {
    event.preventDefault();
    if (locked.current || !loaded) return;
    locked.current = true; setBusy('save'); setError(''); setNotice('');
    const input = {...form, address:form.address.trim(), chain:form.chain.trim(), label:form.label.trim()};
    const source = chosen && chosen.address === input.address && (chosen.chain || '') === input.chain ? 'site-report' : 'manual';
    try {
      const result = await api('wallet.identity.save', {profileId, ...input, source});
      const record = identityFrom(result);
      if (!record) throw new Error('没有收到保存后的地址，请重新读取登记。');
      if (alive.current) {setIdentity(record); setForm(formFor(record)); setChosen(null); setConfirmClear(false); setNotice('主钱包地址已保存在本机'); onChanged?.();}
    } catch (error) {if (alive.current) setError(displayError(error));}
    finally {locked.current = false; if (alive.current) setBusy('');}
  };
  const clear = async () => {
    if (locked.current) return;
    locked.current = true; setBusy('clear'); setError(''); setNotice('');
    try {
      const result = await api('wallet.identity.clear', {profileId});
      if (identityFrom(result) !== null) throw new Error('这条登记尚未清除，请重试。');
      if (alive.current) {setIdentity(null); setForm(emptyForm()); setChosen(null); setConfirmClear(false); setCandidates([]); setReadMessage(''); setNotice('本机钱包登记已清除'); onChanged?.();}
    } catch (error) {if (alive.current) setError(displayError(error));}
    finally {locked.current = false; if (alive.current) setBusy('');}
  };
  const disabled = loading || !!busy || !loaded;
  return <dialog ref={dialog} className="wallet-identity-dialog" aria-label={`${profile.name} 的主钱包`} onCancel={event => {event.preventDefault(); onClose();}}>
    <header className="wi-heading"><div><span>环境钱包登记</span><h2>{profile.name} 的主钱包</h2></div><button type="button" aria-label="关闭钱包登记" onClick={onClose}><X size={19}/></button></header>
    <div className="wi-body">
      <p className="wi-intro">每个环境保存一条主钱包地址，方便核对参与项目时使用的账户。登记只保存在本机。</p>
      {error && <div className="wi-error" role="alert">{error}</div>}
      {notice && <div className="wi-notice" role="status"><Check size={15}/>{notice}</div>}
      {loading ? <p className="wi-loading" role="status"><LoaderCircle size={17} className="wi-spin"/>正在读取本机登记…</p> : !loaded ? <button type="button" onClick={load}><RefreshCw size={15}/>重新读取登记</button> : <section className="wi-saved" aria-label="已登记主钱包">
        <div className="wi-section-title"><h3>{identity ? '已登记地址' : '这个环境还没有登记钱包'}</h3>{identity && <button type="button" className="wi-text-button" disabled={!!busy} onClick={async () => {setError(''); try {await navigator.clipboard.writeText(identity.address); if (alive.current) setNotice('地址已复制');} catch {if (alive.current) setError('复制失败，请选择下方完整地址后手动复制。');}}}><Copy size={14}/>复制地址</button>}</div>
        {identity ? <><code className="wi-address">{identity.address}</code><dl className="wi-metadata"><div><dt>链</dt><dd>{identity.chain || '未填写'}</dd></div>{identity.label && <div><dt>备注</dt><dd>{identity.label}</dd></div>}<div><dt>来源</dt><dd>{sourceName(identity.source)}</dd></div><div><dt>核对时间</dt><dd>{checkedAt(identity.observedAt)}</dd></div></dl></> : <p>可以手动填写，也可以查看已连接网页报告的候选地址。</p>}
      </section>}
      <section className="wi-reader" aria-label="读取候选钱包地址"><div className="wi-section-title"><h3>从已连接网页读取</h3><button type="button" disabled={disabled} onClick={read}>{busy === 'read' ? <LoaderCircle size={15} className="wi-spin"/> : <Search size={15}/>} {busy === 'read' ? '正在读取…' : '读取候选地址'}</button></div><p>只查看网页已经提供的账户。手动浏览模式读不到时，可直接在下方填写，无需切换环境或输入钱包密码。</p>{readMessage && <p className="wi-read-message" role="status">{readMessage}</p>}{candidates.length > 0 && <div className="wi-candidates">{candidates.map((candidate,index) => <article key={`${candidate.address}:${candidate.chain || ''}:${index}`}><code className="wi-address">{candidate.address}</code><small>{candidate.chain || '链未报告'}{candidate.origin ? ` · ${candidate.origin}` : ''}</small><small>读取时间：{checkedAt(candidate.observedAt)}</small><button type="button" disabled={disabled} onClick={() => {setForm(old => ({...old,address:candidate.address,chain:candidate.chain || ''})); setChosen(candidate); setConfirmClear(false); setNotice('候选已填入，请与钱包账户核对后保存。');}}>{chosen === candidate ? <Check size={14}/> : null}填入此地址</button></article>)}</div>}</section>
      <form className="wi-form" onSubmit={save}>
        <h3>{identity ? '编辑本机登记' : '登记主钱包'}</h3>
        <label>钱包地址<input value={form.address} onChange={event => change('address',event.target.value)} disabled={disabled} required maxLength={256} autoComplete="off" spellCheck={false} placeholder="粘贴公开的钱包地址"/></label>
        <div className="wi-form-grid"><label>链（可选）<input value={form.chain} onChange={event => change('chain',event.target.value)} disabled={disabled} maxLength={64} autoComplete="off" placeholder="例如 Ethereum、Solana、TRON"/></label><label>备注（可选）<input value={form.label} onChange={event => change('label',event.target.value)} disabled={disabled} maxLength={80} placeholder="例如主账户、测试账户"/></label></div>
        <p className="wi-save-source">本次保存来源：{chosen ? '已连接网页报告，等待你核对' : '手动登记'}。保存后更新核对时间。</p>
        <div className="wi-actions">{identity && <button type="button" className="wi-clear" disabled={disabled} onClick={() => setConfirmClear(true)}><Trash2 size={14}/>清除登记</button>}<button type="submit" className="primary" disabled={disabled || !form.address.trim()}>{busy === 'save' ? <LoaderCircle size={15} className="wi-spin"/> : <Check size={15}/>} {busy === 'save' ? '正在保存…' : '确认保存主钱包'}</button></div>
      </form>
      {confirmClear && <section className="wi-confirm" aria-label="确认清除登记"><h3>清除这个环境的地址记录？</h3><p>只清除本机登记，钱包账户和浏览器数据保持原样。</p><div><button type="button" disabled={!!busy} onClick={() => setConfirmClear(false)}>保留登记</button><button type="button" disabled={!!busy} onClick={clear}>{busy === 'clear' ? '正在清除…' : '确认清除登记'}</button></div></section>}
    </div>
  </dialog>;
}
