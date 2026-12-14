'use strict';

const HOMES = {metamask:'/home.html', unisat:'/index.html'};
// Only neutral full-page views may be reused. In particular, an existing
// notification, approval, transaction or connection route belongs to its caller.
const IDLE_HASHES = new Set(['', '#', '#/', '#/unlock']);

function walletHome(extension, origins) {
  const entry = HOMES[extension?.provider];
  if (!entry || extension.enabled !== true || !/^[a-p]{32}$/.test(extension.chromeId || '')) {
    throw Error('请先安装并启用这个环境的钱包');
  }
  const origin = 'chrome-extension://' + extension.chromeId;
  if (!Array.isArray(origins) || origins.length !== 1 || origins[0] !== origin) {
    throw Error('钱包解锁流程来源与已安装扩展不匹配');
  }
  return origin + entry;
}

function reusableWalletHome(page, home) {
  if (!page || page.isClosed()) return false;
  try {
    const url = new URL(page.url()), expected = new URL(home);
    return url.protocol === expected.protocol && url.host === expected.host &&
      url.pathname === expected.pathname && !url.search && IDLE_HASHES.has(url.hash);
  } catch { return false; }
}

async function withWalletUnlockTab({context, getActive, setActive, extension, origins, canUsePage=()=>true}, unlock) {
  // Validate before creating/navigating any page. Extension identity is resolved
  // from the enabled local wallet catalog by the runtime, never from a website.
  const home = walletHome(extension, origins), original = getActive();
  let page;
  try {
    for (const candidate of context.pages()) {
      if (!canUsePage(candidate) || !reusableWalletHome(candidate, home)) continue;
      // A popup can have a neutral URL while waiting for its pending request.
      // Never repurpose a page owned by another tab, even at the wallet home.
      let opener;
      try { opener = await candidate.opener(); } catch { continue; }
      if (!opener && reusableWalletHome(candidate, home)) { page = candidate; break; }
    }
    if (!page) {
      page = await context.newPage();
      await page.goto(home, {waitUntil:'domcontentloaded'});
    }
    // This is only the runtime's page reference. No UI focus or desktop input.
    setActive(page);
    return await unlock(page);
  } finally {
    // Also restore after tab creation/navigation or unlock failures. Do not
    // navigate the original page or touch any wallet confirmation popup.
    setActive(original);
  }
}

module.exports = {withWalletUnlockTab};
