import React, {useRef, useState} from 'react';
import {Layers3, Pause, Play, LoaderCircle} from 'lucide-react';
import {displayError} from './display-error.js';
import './task-groups.css';

const finishedStates = new Set(['done', 'completed', 'released', 'cancelled', 'canceled', 'expired', 'failed', 'error', 'suspended']);
const pageIdsFor = task => [...new Set([...(Array.isArray(task.pageIds) ? task.pageIds : []), task.pageId].filter(Boolean))];

export function taskGroupPausedByEnvironment(task, humanControl) {
  if (humanControl?.active !== true || humanControl.scoped === true) return false;
  const pageIds = pageIdsFor(task), resumed = new Set(Array.isArray(humanControl.resumedPageIds) ? humanControl.resumedPageIds : []);
  return !pageIds.length || !pageIds.every(pageId => resumed.has(pageId));
}

export function taskGroupState(task, environmentPaused = false) {
  if (environmentPaused || task.humanPaused || task.status === 'paused') return {label: '已暂停', tone: 'paused'};
  const waiting = String(task.waitingFor || '').toLowerCase();
  if (waiting.startsWith('resource:site:')) return {label: '等待登录状态', tone: 'waiting'};
  if (waiting.startsWith('resource:identity') || waiting.includes('wallet')) return {label: '等待钱包', tone: 'waiting'};
  if (waiting.startsWith('page:') || waiting === 'page') return {label: '等待页面', tone: 'waiting'};
  if (task.status === 'waiting_confirmation' || waiting === 'owner_confirmation') return {label: '等待你确认', tone: 'waiting'};
  if (task.status === 'active' || task.status === 'running') return {label: '正在执行', tone: 'running'};
  if (task.status === 'queued' || task.status === 'ready') return {label: '等待执行', tone: 'waiting'};
  return {label: '等待状态', tone: 'waiting'};
}

export default function TaskGroupsBar({profile, disabled = false}) {
  const [pending, setPending] = useState({}), [errors, setErrors] = useState({});
  const pendingRef = useRef(new Set());
  const tasks = (profile.automationStatus?.tasks || []).filter(task => task.id && (!finishedStates.has(task.status) || task.humanPaused && ['suspended', 'released'].includes(task.status)));
  const environmentPaused = profile.humanControl?.active === true && profile.humanControl?.scoped !== true;
  const partiallyResumed = environmentPaused && tasks.some(task => !task.humanPaused && task.status !== 'paused' && !taskGroupPausedByEnvironment(task, profile.humanControl));
  if (!tasks.length) return null;

  async function control(task, action) {
    if (disabled || pendingRef.current.has(task.id)) return;
    pendingRef.current.add(task.id);
    setPending(previous => ({...previous, [task.id]: action}));
    setErrors(previous => ({...previous, [task.id]: ''}));
    try {
      const result = await window.satloot.call('browser.task-group-control', {id: profile.id, taskId: task.id, action});
      if (result?.ok === false) throw new Error(result.error || '任务组操作未完成，请重试。');
    } catch (error) {
      setErrors(previous => ({...previous, [task.id]: displayError(error)}));
    } finally {
      pendingRef.current.delete(task.id);
      setPending(previous => ({...previous, [task.id]: null}));
    }
  }

  return <section className="task-groups-bar" aria-label="当前环境任务组">
    <div className="task-groups-heading">
      <strong><Layers3 size={14} aria-hidden="true"/>任务组 <span>{tasks.length}</span></strong>
      <span className={environmentPaused ? 'task-groups-paused-note' : 'task-groups-note'}>
        {environmentPaused ? partiallyResumed ? '总开关已暂停 · 部分任务组已恢复' : '总开关已暂停 · 点击上方“继续全部”恢复' : '不同页面可同时执行 · 钱包依次处理'}
      </span>
    </div>
    <div className="task-groups-list" role="list" aria-label="可独立控制的任务组" tabIndex={0}>
      {tasks.map(task => {
        const name = task.name || '浏览器任务', pageIds = pageIdsFor(task);
        const selected = pageIds.includes(profile.view?.activePageId);
        const paused = task.humanPaused === true || task.status === 'paused';
        const groupPausedByEnvironment = taskGroupPausedByEnvironment(task, profile.humanControl);
        const state = taskGroupState(task, groupPausedByEnvironment), action = paused ? 'resume' : 'pause';
        const working = pending[task.id], error = errors[task.id];
        return <article className={'task-group ' + (selected ? 'selected ' : '') + state.tone} role="listitem" key={task.id} data-task-id={task.id} aria-busy={!!working}>
          <div className="task-group-controls">
            <button type="button" className="task-group-select" aria-label={'查看「' + name + '」的页面'} aria-pressed={selected}
              title={name + (pageIds.length ? ' · 点击查看此组页面' : ' · 尚无可查看的页面')} disabled={disabled || !!working || !pageIds.length} onClick={() => control(task, 'select')}>
              <strong>{name}</strong>
              <span className="task-group-details"><span className="task-group-status" role="status"><i aria-hidden="true"/>{state.label}</span><span>{pageIds.length} 个页面</span></span>
            </button>
            <button type="button" className="task-group-toggle" aria-label={(paused ? '继续' : '暂停') + '任务组「' + name + '」'}
              title={groupPausedByEnvironment ? '先点击上方“继续全部”恢复总开关' : (paused ? '只继续此任务组' : '只暂停此任务组')}
              disabled={disabled || !!working || groupPausedByEnvironment} onClick={() => control(task, action)}>
              {working && working !== 'select' ? <LoaderCircle size={13} className="task-group-spinner" aria-hidden="true"/> : paused ? <Play size={13} aria-hidden="true"/> : <Pause size={13} aria-hidden="true"/>}
              {working === 'pause' ? '暂停中' : working === 'resume' ? '继续中' : paused ? '继续' : '暂停'}
            </button>
          </div>
          {error && <p className="task-group-error" role="alert">{error}</p>}
        </article>;
      })}
    </div>
  </section>;
}
