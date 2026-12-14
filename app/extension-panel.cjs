const {createViewStream} = require('./view-stream.cjs');
const {extensionPage, walletUrl, walletNotification, environmentPages} = require('./extension-pages.cjs');

// Present Chrome's real extension document alongside the website. This module
// does not reproduce wallet controls, access its storage, or approve requests.
function createExtensionPanel({context, profile, pageId, epoch, invalidate, bind,
  getMainPage, enabled, canInteract, notify, onMessage}) {
  let current = null, visible = false, error = '', opening = Promise.resolve();
  const owned = new WeakSet();
  const live = () => current && !current.isClosed() ? current : null;
  const stream = createViewStream({context, profile, pageId, epoch,
    getActive:live, enabled:() => enabled() && visible,
    onFrame:frame => onMessage({...frame, surface:'extension'})});

  function state() {
    const page = live(), entry = page && extensionPage(page.url(), profile);
    const request = !!page && walletNotification(page.url(), profile) &&
      /^#\/?(?:unlock|connect|confirmation|confirm|permissions)(?:[/?-]|$)/i.test(new URL(page.url()).hash);
    return {visible:visible && !!page, pageId:page ? pageId(page) : null,
      extensionId:entry?.extension.id || null, name:entry?.extension.name || '扩展与钱包',
      provider:entry?.extension.provider || null, url:entry?.url || '',
      request, error};
  }
  async function start() {
    if (!visible || !live() || !enabled()) return;
    const result = await stream.start();
    if (result?.code === 'VIEW_UNAVAILABLE') error = result.message;
  }
  function show(page) {
    if (page.isClosed() || !extensionPage(page.url(), profile)) return;
    owned.add(page); current = page; visible = true; error = ''; invalidate(page);
    notify(); return start().catch(() => {error = '钱包画面暂时无法显示，请点击刷新钱包';notify();});
  }
  function observe(page) {
    if (!extensionPage(page.url(), profile)) return;
    owned.add(page);
    // A wallet request can be shown without switching or claiming the dapp tab.
    // Manual input remains blocked while an AI owns resources in this profile.
    if (walletNotification(page.url(), profile) || !live()) show(page);
  }
  function changed(page) {
    if (extensionPage(page.url(), profile)) owned.add(page);
    if (walletNotification(page.url(), profile)) observe(page);
    else if (current === page && visible) {start().catch(() => {});notify();}
  }
  function closed(page) {
    if (current !== page) return;
    current = null; visible = false; error = ''; stream.stop().catch(() => {}); notify();
  }
  async function open(extensionId) {
    const extension = profile.extensions.find(e => e.enabled && e.id === extensionId);
    if (!extension) throw Error('扩展未启用，请在扩展与钱包中启用');
    const url = walletUrl(extension), home = new URL(url);
    const existing = environmentPages(context, profile).filter(p =>
      p !== getMainPage() && extensionPage(p.url(), profile)?.extension.id === extension.id);
    // Always return to a pending native request, including an unchanged unlock
    // document. Repeated eth_requestAccounts need not create another Chrome page.
    let page = existing.find(p => walletNotification(p.url(), profile)) ||
      existing.find(p => new URL(p.url()).pathname === home.pathname);
    if (!page) {
      if (!canInteract()) throw Error('AI 正在使用此环境，请先释放任务再新开钱包');
      page = await context.newPage(); owned.add(page); bind(page);
      await page.goto(url, {waitUntil:'domcontentloaded'});
    }
    await show(page); return state();
  }
  async function command(action, input = {}) {
    if (action === 'open') {
      const result = opening.then(() => open(input.extensionId));
      opening = result.catch(() => {}); return result;
    }
    if (action === 'hide') {
      // Hiding does not cancel a request or close its Chrome document.
      visible = false; await stream.stop(); notify(); return state();
    }
    if (action === 'paint') {
      const result = await stream.paint();
      if (result.code === 'VIEW_UNAVAILABLE') {error = result.message;notify();}
      return result;
    }
    throw Error('不支持的钱包面板操作');
  }
  return {state, command, observe, changed, closed, start,
    stop:() => stream.stop(), page:live, owns:page => owned.has(page),
    acceptsFrame:input => stream.acceptsFrame(input),
    matches:page => visible && live() === page};
}
module.exports = {createExtensionPanel};
