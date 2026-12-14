// A late input response belongs to the frame it was sent against. It must not
// replace a newer navigation result or replay an action on a different page.
export function inputFailureDisposition({message,kind,submitted,latest,sameNavigation}) {
  if (!sameNavigation) return {action:'ignore'};
  const stale=/画面已经更新|标签页已经切换|STALE_FRAME/.test(String(message));
  if (!stale) return {action:'error',message};
  const newer=latest&&(latest.epoch!==submitted.epoch||Number(latest.at)>Number(submitted.at));
  if (newer) return {action:'ignore'};
  return {action:'refresh',prompt:kind==='move'?'':'画面已更新，请在新画面上重试刚才的操作。'};
}
