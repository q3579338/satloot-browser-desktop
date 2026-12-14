'use strict';

// Apply a relative move to the latest library, so a concurrently added profile
// cannot be dropped by a stale renderer's full ordering array.
function moveProfile(vault, {id, targetId, position} = {}) {
  const previous = vault.data.profiles;
  const from = previous.findIndex(profile => profile.id === id);
  if (from < 0) throw Error('环境已不存在，请刷新环境列表');
  if (!['before', 'after', 'first', 'last'].includes(position)) throw Error('环境移动位置不正确');
  if (['before', 'after'].includes(position) && !previous.some(profile => profile.id === targetId)) throw Error('目标环境已不存在，请重新拖动');
  if (id === targetId && ['before', 'after'].includes(position)) return {ok: true, changed: false};
  const next = previous.filter(profile => profile.id !== id);
  const to = position === 'first' ? 0 : position === 'last' ? next.length : next.findIndex(profile => profile.id === targetId) + (position === 'after' ? 1 : 0);
  next.splice(to, 0, previous[from]);
  if (next.every((profile, index) => profile === previous[index])) return {ok: true, changed: false};
  vault.data.profiles = next;
  try { vault.persist(); } catch (error) { vault.data.profiles = previous; throw error; }
  return {ok: true, changed: true};
}
module.exports = {moveProfile};
