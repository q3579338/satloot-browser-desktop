// Wallet action popups have a different lifecycle from persistent browser tabs.
// Use official full-page entries for shortcuts without changing wallet data/code.
const HOMES = {metamask:'home.html', binance:'index.html', unisat:'index.html'};
function extensionPage(url, profile) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'chrome-extension:') return null;
    const extension = profile.extensions.find(e => e.enabled && e.chromeId === parsed.host);
    if (!extension) return null;
    return {extension, pathname:parsed.pathname, url:parsed.href};
  } catch { return null; }
}
function walletUrl(extension) {
  const entry = HOMES[extension.provider] || extension.entry;
  if (!entry || !/^[a-p]{32}$/.test(extension.chromeId)) throw Error('此扩展没有可用的内部页面入口');
  const origin = 'chrome-extension://' + extension.chromeId;
  const url = new URL(entry, origin + '/');
  if (url.protocol !== 'chrome-extension:' || url.host !== extension.chromeId) throw Error('扩展页面地址不正确');
  return url.href;
}
function walletNotification(url, profile) {
  const page = extensionPage(url, profile);
  if (!page) return false;
  return page.extension.provider === 'metamask' && /^\/(?:notification(?:-init)?|sidepanel)\.html$/.test(page.pathname);
}
function restoreExtensionUrl(url, profile) {
  const page = extensionPage(url, profile);
  return page?.extension.provider === 'metamask' && /^\/popup(?:-init)?\.html$/.test(page.pathname) ? walletUrl(page.extension) : url;
}
// Attaching Chrome's side panels also exposes extension offscreen documents.
// They must keep running, but are not user tabs and must not be restored as tabs.
function isBackgroundExtensionUrl(url, profile) {
  if(String(url).startsWith('chrome-extension://hhppekclhgfpjcjgfkmmakpmjedinjij/'))return true;
  if(String(url).startsWith('chrome://extensions/?satloot-internal=1'))return true;
  const page = extensionPage(url, profile);
  return !!page && /^\/(?:offscreen|background|_generated_background_page)\.html$/.test(page.pathname);
}
function environmentPages(context, profile) {
  return context.pages().filter(page => !page.isClosed() && !isBackgroundExtensionUrl(page.url(), profile));
}
module.exports = {extensionPage, walletUrl, walletNotification, restoreExtensionUrl, isBackgroundExtensionUrl, environmentPages};
