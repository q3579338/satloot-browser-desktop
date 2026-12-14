import React, {useRef, useState} from 'react';
import {Plus} from 'lucide-react';
import './environment-tabs.css';

const dragType = 'application/x-satloot-environment';
export default function EnvironmentTabs({profiles, selected, mainProfileId, onSelect, onNew, onManage, onStartupMenu, onMove, onError}) {
  const drag = useRef(null), saving = useRef(false), ignoreClickUntil = useRef(0);
  const [marker, setMarker] = useState(null), [moving, setMoving] = useState(false), [notice, setNotice] = useState('');
  const reset = () => {drag.current = null; setMarker(null); ignoreClickUntil.current = Date.now() + 250;};
  const save = async input => {
    if (saving.current) return;
    saving.current = true; setMoving(true);
    try {await onMove(input); setNotice('环境顺序已保存');}
    catch (error) {onError(error.message); setNotice('顺序保存失败，请重试');}
    finally {saving.current = false; setMoving(false);}
  };
  const over = (event, profile) => {
    if (!drag.current || drag.current === profile.id || saving.current) return;
    event.preventDefault(); event.dataTransfer.dropEffect = 'move';
    const rect = event.currentTarget.getBoundingClientRect();
    setMarker({id: profile.id, position: event.clientX < rect.x + rect.width / 2 ? 'before' : 'after'});
    const row = event.currentTarget.parentElement, edge = row.getBoundingClientRect();
    if (event.clientX < edge.left + 40) row.scrollLeft -= 22;
    else if (event.clientX > edge.right - 40) row.scrollLeft += 22;
  };
  return <div className="environment-tabs" aria-label="全部环境" aria-busy={moving} onDragLeave={event => {if (!event.currentTarget.contains(event.relatedTarget)) setMarker(null);}}>
    {profiles.map((profile, index) => <button type="button" key={profile.id} data-environment-id={profile.id}
      draggable={!moving} title={profile.name + ' · 拖动调整顺序 · Alt + 左右方向键移动 · 右键设置'}
      className={[profile.id === selected ? 'active' : '', marker?.id === profile.id ? 'insert-' + marker.position : ''].filter(Boolean).join(' ')}
      onContextMenu={event => onStartupMenu?.(event, profile)}
      onDragStart={event => {if (saving.current) {event.preventDefault(); return;} drag.current = profile.id; event.dataTransfer.setData(dragType, profile.id); event.dataTransfer.effectAllowed = 'move'; setNotice('');}}
      onDragOver={event => over(event, profile)} onDragEnd={reset}
      onDrop={event => {
        const id = drag.current;
        if (!id || id === profile.id || event.dataTransfer.getData(dragType) !== id) return;
        event.preventDefault();
        const rect = event.currentTarget.getBoundingClientRect(), position = event.clientX < rect.x + rect.width / 2 ? 'before' : 'after';
        reset(); save({id, targetId: profile.id, position});
      }}
      onKeyDown={event => {
        if (!event.altKey || !['ArrowLeft', 'ArrowRight'].includes(event.key) || saving.current) return;
        event.preventDefault(); const offset = event.key === 'ArrowLeft' ? -1 : 1, target = profiles[index + offset];
        if (target) save({id: profile.id, targetId: target.id, position: offset < 0 ? 'before' : 'after'});
      }}
      onClick={() => {if (Date.now() >= ignoreClickUntil.current && !drag.current) onSelect(profile);}}>
      <span className={'dot ' + (profile.status === 'running' ? '' : 'stopped')}/>{profile.name}
      {mainProfileId === profile.id && <small className="main-profile-mark">主</small>}{profile.runtimeRole === 'ai' && <small>AI</small>}
    </button>)}
    <button type="button" onClick={onNew}><Plus size={14}/>新建环境</button><button type="button" className="environment-library" onClick={onManage}>环境库</button>
    <span className="environment-order-notice" role="status">{notice}</span>
  </div>;
}
