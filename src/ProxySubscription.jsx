import React, {useEffect, useRef, useState} from 'react';
import {Download, Link2} from 'lucide-react';
import './ProxySubscription.css';

export default function ProxySubscription({invoke, onImported}) {
  const [url, setUrl] = useState('');
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [report, setReport] = useState(null);
  const generation = useRef(0);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; generation.current++; }; }, []);

  async function load(event) {
    event.preventDefault();
    if (busy || !url.trim()) return;
    const request = ++generation.current;
    setBusy('preview'); setError(''); setPreview(null); setReport(null);
    try {
      const result = await invoke('proxy.subscription.preview', {url: url.trim()});
      if (alive.current && generation.current === request) setPreview(result);
    } catch (failure) {
      if (alive.current && generation.current === request) setError(failure?.message || '订阅预览未完成，请重试');
    } finally { if (alive.current && generation.current === request) setBusy(''); }
  }

  async function importPreview() {
    if (busy || !preview?.previewId || !preview.summary.valid) return;
    const request = ++generation.current;
    const previewId = preview.previewId;
    setBusy('import'); setError('');
    try {
      const result = await invoke('proxy.import', {previewId});
      if (!alive.current || generation.current !== request) return;
      setPreview(null); setUrl(''); setReport(result);
      try { await onImported?.(result); }
      catch { if (alive.current) setError('线路已导入，列表刷新未完成，请重新打开线路库查看。'); }
    } catch (failure) {
      if (alive.current && generation.current === request) {
        setPreview(null);
        setError(failure?.message || '订阅导入未完成，请重新预览');
      }
    } finally { if (alive.current && generation.current === request) setBusy(''); }
  }

  return <section className="panel proxy-subscription" aria-labelledby="proxy-subscription-title">
    <div className="proxy-subscription-heading"><h2 id="proxy-subscription-title"><Link2 size={18}/>订阅导入</h2><span>先预览，再导入线路库</span></div>
    <form onSubmit={load} className="proxy-subscription-form">
      <label htmlFor="proxy-subscription-url">HTTPS 订阅链接</label>
      <div className="proxy-subscription-input-row"><input id="proxy-subscription-url" type="url" required maxLength={8192} value={url}
        disabled={!!busy} onChange={event => { generation.current++; setUrl(event.target.value); setPreview(null); setReport(null); setError(''); }}
        placeholder="https://…" autoComplete="off" spellCheck={false}/><button type="submit" disabled={!!busy || !url.trim()}>{busy === 'preview' ? '正在读取…' : '读取并预览'}</button></div>
      <p className="proxy-subscription-hint">支持分享链接列表、Base64 文本订阅，最多 5000 条。订阅链接仅用于本次读取。</p>
    </form>
    {error && <div className="proxy-subscription-error" role="alert">{error}</div>}
    {preview && <div className="proxy-subscription-preview" aria-live="polite">
      <div className="proxy-subscription-counts"><strong>可导入 {preview.summary.valid} 条</strong><span>共 {preview.summary.total} 条</span>{preview.summary.invalid > 0 && <span>格式有误 {preview.summary.invalid} 条</span>}</div>
      {!!preview.errors?.length && <details><summary>查看格式问题</summary><ul>{preview.errors.map(item => <li key={item.line}>第 {item.line} 条：{item.error}</li>)}</ul>{preview.omittedErrors > 0 && <p>另有 {preview.omittedErrors} 条格式问题，导入时会一并跳过。</p>}</details>}
      <div className="proxy-subscription-actions"><span>{preview.summary.valid ? '只导入有效线路；重复线路会跳过。' : '没有可导入线路，请检查订阅格式。'}</span><button className="primary" type="button" disabled={!!busy || !preview.summary.valid} onClick={importPreview}><Download size={15}/>{busy === 'import' ? '正在导入…' : '导入 ' + preview.summary.valid + ' 条线路'}</button></div>
    </div>}
    {report && <div className="proxy-subscription-success" role="status">已导入 {report.added || 0} 条线路，跳过重复 {report.duplicates || 0} 条。可在线路库中为环境选择。</div>}
  </section>;
}
