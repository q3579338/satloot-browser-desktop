import React, {useEffect, useState} from 'react';
import {Archive, ArrowLeft, FolderOpen, RotateCcw, Trash2, X} from 'lucide-react';
import {displayError} from './display-error.js';
import './archived-profiles.css';
const bytes = n => n < 1024 * 1024 ? (n / 1024).toFixed(1) + ' KB' : n < 1024 ** 3 ? (n / 1024 ** 2).toFixed(1) + ' MB' : (n / 1024 ** 3).toFixed(2) + ' GB';
const api = (action, input = {}) => window.satloot.call(action, input);

export default function ArchivedProfiles({onBack}) {
  const [entries, setEntries] = useState(null), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [confirmation, setConfirmation] = useState(null), [checked, setChecked] = useState(false), [result, setResult] = useState(null);
  async function refresh() { setEntries(await api('archive.list')); }
  useEffect(() => { let alive = true; api('archive.list').then(v => { if (alive) setEntries(v); }).catch(e => { if (alive) setError(displayError(e)); }); return () => { alive = false; }; }, []);
  async function run(fn) {
    setError(''); setBusy(true);
    try { await fn(); } catch (e) { setError(displayError(e)); } finally { setBusy(false); }
  }
  async function prepare(ids) {
    await run(async () => { setResult(null); setChecked(false); setConfirmation(await api('archive.prepareDelete', {ids})); });
  }
  async function remove() {
    await run(async () => {
      const r = await api('archive.delete', {token: confirmation.token});
      setResult(r); setConfirmation(null); await refresh();
    });
  }
  return <section className="archived-profiles">
    <div className="archive-toolbar"><button onClick={onBack}><ArrowLeft size={15}/>返回环境库</button>
      <h2><Archive size={18}/>已归档 <span>{entries?.length ?? '…'}</span></h2>
      <button disabled={busy} onClick={() => run(() => api('archive.folder'))}><FolderOpen size={15}/>打开归档目录</button>
      <button className="danger-outline" disabled={busy || !entries?.length} onClick={() => prepare(entries.map(a => a.id))}><Trash2 size={15}/>清空归档</button>
    </div>
    <p className="archive-explanation">归档环境保存在本机，可以恢复。占用大小包含网站缓存、扩展和环境数据，是磁盘空间，不是运行内存。永久删除会移除这份环境的网站和钱包数据；已导出的加密备份仍保留。</p>
    {error && <div className="alert" role="alert">{error}</div>}
    {busy && <p role="status">正在处理，请稍候…</p>}
    {result && <div className={'archive-result ' + (result.failed.length ? 'partial' : '')} role="status">
      <strong>{result.deleted.length ? `已永久删除 ${result.deleted.length} 份归档` : '没有删除归档'}{result.failed.length ? `，${result.failed.length} 份未完成` : ''}</strong>
      {result.failed.map(a => <p key={a.id}>{a.name}：{a.error}</p>)}
    </div>}
    {entries?.map(a => <article className="archive-card" key={a.id}>
      <Archive size={23}/><div className="archive-info"><h3>{a.name}</h3>
        <p>归档于 {new Date(a.archivedAt).toLocaleString('zh-CN', {hour12: false})}</p>
        {a.deletePending ? <p className="archive-warning">上次删除未完成，可以继续清理；此归档不能恢复。</p> : !a.hasMetadata && <p>旧版归档缺少配置记录，文件仍保留，可打开目录查看。</p>}
        {a.problem && <p className="archive-warning">{a.problem}</p>}
      </div><div className="archive-actions">
        <button disabled={busy || !a.canRestore} onClick={() => run(async () => { await api('archive.restore', {id: a.id}); setResult(null); await refresh(); })}><RotateCcw size={14}/>恢复环境</button>
        <button disabled={busy || !!a.problem || !a.dataPresent} onClick={() => run(() => api('archive.folder', {id: a.id}))}><FolderOpen size={14}/>目录</button>
        <button className="danger-outline" disabled={busy || !!a.problem} onClick={() => prepare([a.id])}><Trash2 size={14}/>永久删除</button>
      </div>
    </article>)}
    {entries?.length === 0 && <div className="empty"><Archive size={42}/><h3>没有已归档环境</h3><p>环境库中的“归档环境”会把环境移到这里。</p></div>}
    {confirmation && <div className="modal-backdrop"><section className="modal archive-confirm" role="dialog" aria-modal="true" aria-labelledby="archive-confirm-title">
      <header className="modal-header"><h2 id="archive-confirm-title">永久删除 {confirmation.count} 份归档</h2><button aria-label="取消删除" disabled={busy} onClick={() => setConfirmation(null)}><X size={18}/></button></header>
      <div className="modal-body"><p>将删除以下归档中的网站登录数据、钱包扩展数据和本机凭据。这一步无法撤销。</p>
        <ul>{confirmation.items.map(a => <li key={a.id}><strong>{a.name}</strong><span>{a.files} 个文件 · {bytes(a.bytes)}</span></li>)}</ul>
        <p>共 {bytes(confirmation.bytes)}。环境库里的环境和已有加密备份不会被清空。</p>
        <label className="check"><input type="checkbox" checked={checked} disabled={busy} onChange={e => setChecked(e.target.checked)}/>我已确认这些归档不再需要，或已有可恢复的加密备份。</label>
        {error && <p role="alert">{error}</p>}
      </div><footer className="modal-footer"><button disabled={busy} onClick={() => setConfirmation(null)}>取消</button><button className="danger" disabled={busy || !checked} onClick={remove}>{busy ? '正在删除…' : '确认永久删除'}</button></footer>
    </section></div>}
  </section>;
}
