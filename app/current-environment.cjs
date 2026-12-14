'use strict';

const activeStates = new Set(['active', 'queued', 'ready', 'running', 'waiting_confirmation', 'cancelling']);
const fail = (code, message, details) => Object.assign(Error(message), {code, details});

// Selection is manager UI state, never a profile setting. Admission reservations
// cover the interval before a browser publishes its first task status.
function createCurrentEnvironment({profiles, children, transitioning = () => false, onStarted = () => {}}) {
  let selected = null, revision = 0;
  const pending = new Map();
  function select(profileId) {
    if (!profiles().some(p => p.id === profileId)) throw fail('ENVIRONMENT_NOT_FOUND', '这个环境已不存在，请重新选择');
    if (selected !== profileId) { selected = profileId; revision++; }
    return {ok: true, profileId: selected};
  }
  function snapshot() {
    const list = profiles(), current = list.find(p => p.id === selected);
    const busyEnvironments = list.filter(p => {
      const rec = children.get(p.id), agent = rec?.agentStatus;
      return [...pending.values()].includes(p.id) || transitioning(p.id) ||
        rec?.recoveryStatus || rec?.privacyMode || activeStates.has(rec?.automation?.status) ||
        activeStates.has(agent?.status) || agent?.tasks?.some(t => activeStates.has(t.status)) ||
        agent?.pendingApprovals?.length;
    }).map(p => ({id: p.id, name: p.name}));
    return {currentEnvironment: current ? {id: current.id, name: current.name} : null,
      busyEnvironments, canUseCurrent: !!current && !busyEnvironments.length};
  }
  function begin({profileId, useCurrent = false, name}) {
    const context = snapshot();
    if (useCurrent) {
      if (!context.currentEnvironment) throw fail('CURRENT_ENVIRONMENT_REQUIRED', '请先在 SATLOOT 选择一个环境，再开始任务');
      if (profileId !== context.currentEnvironment.id) throw fail('CURRENT_ENVIRONMENT_CHANGED', '当前环境已切换；请重新读取环境状态后开始，尚未启动任务');
      if (context.busyEnvironments.length) throw fail('ENVIRONMENT_BUSY', '已有环境正在执行或等待处理；请继续原任务，或明确指定环境排队', {busyEnvironments: context.busyEnvironments, outcome: 'not-dispatched'});
    }
    const profile = profiles().find(p => p.id === profileId);
    if (!profile) throw fail('ENVIRONMENT_NOT_FOUND', '这个环境已不存在，请重新选择');
    const token = Symbol(), startedRevision = revision, show = context.busyEnvironments.length === 0;
    pending.set(token, profileId);
    let finished = false;
    return {
      complete(result) {
        if (finished || result?.ok === false || result?.queued || result?.task?.status === 'queued' || !show || revision !== startedRevision) return;
        // A user's intervening environment choice wins over a delayed start.
        select(profileId);
        try { onStarted({profileId, environmentName: profile.name, taskName: result?.task?.name || name || '浏览器任务', selectedByDefault: useCurrent}); } catch { /* UI delivery cannot change an executed task result. */ }
      },
      release() { finished = true; pending.delete(token); },
    };
  }
  return {select, snapshot, begin};
}
module.exports = {createCurrentEnvironment};
