'use strict';
// No content scripts, hosts, network, credentials, storage, tab activation or
// debugger attachment. getTargets is used only to map an owned CDP target ID to
// Chrome's tab ID; grouping otherwise uses Chrome's public tab-group API.
function createTabGroupController(api) {
  const owned = new Map(), seen = new Map();
  const colors = new Set(['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange']);
  let tail = Promise.resolve();
  async function apply(request) {
    if (!Array.isArray(request) || request.length > 200) throw Error('Invalid task group request');
    for (const item of request) {
      if (typeof item.taskId !== 'string' || !item.taskId || typeof item.title !== 'string' || item.title.length > 80 || !colors.has(item.color) || !Array.isArray(item.targets) || item.targets.length > 300 || item.targets.some(id => typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id))) throw Error('Invalid task group entry');
    }
    const [targets, tabs, windows, groups] = await Promise.all([
      api.debugger.getTargets(), api.tabs.query({}), api.windows.getAll({}), api.tabGroups.query({}),
    ]);
    const normal = new Set(windows.filter(w => w.type === 'normal').map(w => w.id));
    const byTab = new Map(tabs.map(t => [t.id, t]));
    const byTarget = new Map(targets.filter(t => t.type === 'page' && Number.isInteger(t.tabId)).map(t => [t.id, byTab.get(t.tabId)]));
    const byGroup = new Map(groups.map(g => [g.id, g]));
    const assigned = new Map(), duplicate = new Set(), desired = [];
    for (const item of request) {
      for (const target of new Set(item.targets)) {
        const tab = byTarget.get(target);
        if (!tab || tab.pinned || !normal.has(tab.windowId)) continue;
        // Extension and internal browser surfaces are never task-group members.
        // getTargets supplies URL metadata without the broader tabs permission.
        const url = targets.find(t => t.id === target)?.url || '';
        if (!/^(https?:|about:blank(?:$|[?#])|chrome:\/\/newtab(?:\/|$)|file:)/.test(url)) continue;
        if (assigned.has(tab.id) && assigned.get(tab.id) !== item.taskId) duplicate.add(tab.id);
        assigned.set(tab.id, item.taskId);
        desired.push({item, tab});
      }
    }
    const buckets = new Map(), skipped = [];
    for (const {item, tab} of desired) {
      if (duplicate.has(tab.id)) { skipped.push({tabId:tab.id, reason:'conflicting_task'}); continue; }
      const key = item.taskId + ':' + tab.windowId;
      if (!buckets.has(key)) buckets.set(key, {item, windowId:tab.windowId, tabs:[]});
      buckets.get(key).tabs.push(tab);
    }
    const result = [];
    for (const [key, bucket] of buckets) {
      const {item, windowId} = bucket;
      let record = owned.get(key);
      if (record && !byGroup.has(record.id)) { owned.delete(key); record = null; }
      // Chrome restores native groups itself. Reuse only an exactly matching
      // task-labelled group whose entire membership belongs to this task.
      if (!record) {
        const candidate = groups.find(g => g.windowId === windowId && g.title === item.title && tabs.some(t => t.groupId === g.id) && tabs.filter(t => t.groupId === g.id).every(t => assigned.get(t.id) === item.taskId && !duplicate.has(t.id)));
        if (candidate) { record = {id:candidate.id, title:candidate.title, color:candidate.color}; owned.set(key, record); }
      }
      const knownIds = new Set([...owned.values()].map(g => g.id));
      const add = [];
      for (const tab of bucket.tabs) {
        if (record && tab.groupId === record.id) { seen.set(tab.id, item.taskId); continue; }
        if (tab.groupId !== -1 && !knownIds.has(tab.groupId)) { skipped.push({tabId:tab.id, reason:'existing_manual_group'}); seen.set(tab.id, item.taskId); continue; }
        if (seen.get(tab.id) === item.taskId) { skipped.push({tabId:tab.id, reason:'manual_group_change'}); continue; }
        add.push(tab.id);
      }
      if (add.length) {
        const id = await api.tabs.group(record ? {groupId:record.id, tabIds:add} : {tabIds:add, createProperties:{windowId}});
        if (!record) {
          record = {id, title:item.title, color:item.color}; owned.set(key, record);
          await api.tabGroups.update(id, {title:item.title, color:item.color});
          byGroup.set(id, {id, windowId, title:item.title, color:item.color});
        }
        for (const tabId of add) seen.set(tabId, item.taskId);
      }
      // Do not repeatedly rename, recolor or expand groups: manual adjustments
      // and collapse state belong to the user. Finishing a task keeps its tabs.
      if (record) result.push({taskId:item.taskId, groupId:record.id, windowId, title:record.title, color:record.color, added:add.length});
    }
    for (const id of [...seen.keys()]) if (!byTab.has(id)) seen.delete(id);
    return {ok:true, groups:result, skipped};
  }
  return request => {
    const next = tail.then(() => apply(request));
    tail = next.catch(() => {});
    return next;
  };
}
if (typeof chrome !== 'undefined') globalThis.satlootSyncTabGroups = createTabGroupController(chrome);
if (typeof module !== 'undefined') module.exports = {createTabGroupController};
