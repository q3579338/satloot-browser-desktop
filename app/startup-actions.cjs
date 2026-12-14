'use strict';
const settings = require('./startup-settings.cjs');

function menuTemplate({profiles, current, profileId, save, openSettings, move}) {
  if (!profiles.some(profile => profile.id === profileId)) throw Error('环境不存在');
  const planned = settings.plan(profiles, current).profileIds;
  return [
    {label: current.mainProfileId === profileId ? '当前主环境' : '设为主环境', enabled: current.mainProfileId !== profileId, click: () => save({...current, mainProfileId: profileId, mode: current.mode === 'manager' ? 'main' : current.mode, profileIds: current.mode === 'selected' ? [...new Set([...current.profileIds, profileId])] : current.profileIds})},
    {label: '启动 SATLOOT 时打开此环境', type: 'checkbox', checked: planned.includes(profileId), click: () => {
      const profileIds = planned.includes(profileId) ? planned.filter(id => id !== profileId) : [...planned, profileId];
      save({...current, mode: profileIds.length ? 'selected' : 'manager', profileIds});
    }},
    {type: 'separator'},
    {label: '启动时只打开此环境', click: () => save({...current, mode: 'main', mainProfileId: profileId})},
    {label: '启动时打开全部环境', click: () => save({...current, mode: 'all', mainProfileId: current.mainProfileId || profileId})},
    {label: '启动设置…', click: openSettings},
    ...(move ? [{type: 'separator'},
      {label: '移到最前', enabled: profiles[0]?.id !== profileId, click: () => move({id: profileId, position: 'first'})},
      {label: '移到最后', enabled: profiles.at(-1)?.id !== profileId, click: () => move({id: profileId, position: 'last'})}] : []),
  ];
}

async function runStartup({profiles, current, open, select, onError, isClosing = () => false}) {
  const planned = settings.plan(profiles, current);
  const order = planned.selectedId ? [planned.selectedId, ...planned.profileIds.filter(id => id !== planned.selectedId)] : [];
  const opened = [], failed = [];
  for (const id of order) {
    if (isClosing()) break;
    try {
      await open(id);
      if (isClosing()) break;
      opened.push(id);
      if (opened.length === 1) select(id);
    } catch (error) { failed.push(id); onError?.(id, error); }
  }
  return {opened, failed, selectedId: opened[0] || null};
}

function shouldAutoStart({qa = false, background = false, argv = []}) {
  return !qa && !background && !['--workspace', '--open-environment', '--request', '--no-startup-environments'].some(flag => argv.includes(flag));
}
module.exports = {menuTemplate, runStartup, shouldAutoStart};
