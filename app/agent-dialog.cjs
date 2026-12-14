// A JavaScript alert/confirm can hold Runtime.evaluate open. Observe Chromium's
// dialog event without dismissing or accepting it, so the next tool can inspect
// and handle the real dialog instead of timing out behind the original click.
async function withDialogBoundary(page, operation) {
  let receive;
  const dialog = new Promise((resolve) => {
    receive = () => resolve({ dialogOpened: true, applied: true });
    page.once("dialog", receive);
  });
  const pending = Promise.resolve().then(operation);
  pending.catch(() => {});
  try {
    return await Promise.race([pending, dialog]);
  } finally {
    page.off("dialog", receive);
  }
}
module.exports = { withDialogBoundary };
