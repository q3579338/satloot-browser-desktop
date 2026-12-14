// Lifecycle for an internal page's pixels. Retired sessions cannot publish frames
// or turn a normal navigation/close into an error in the management interface.
const {jpegSize} = require('./frame-size.cjs');
function createViewStream({context, getActive, enabled, epoch, pageId, profile, onFrame}) {
  let generation = 0, current = null, queue = Promise.resolve();
  const dimensions = page => page.viewportSize() || {width:profile.width, height:profile.height};
  const valid = record => record && current === record && record.generation === generation && enabled() && getActive() === record.page && !record.page.isClosed() && epoch(record.page) === record.epoch;
  const waiting = () => ({ok:false, pending:true, code:'VIEW_CHANGING'});
  const geometryFailure = () => ({ok:false, code:'VIEW_UNAVAILABLE', message:'网页画面尺寸暂时无法同步，输入已暂停，请刷新画面后重试'});
  const transient = error => /not attached to an active page|unable to capture screenshot|target.*closed|session.*closed|session.*not found|detached|no target with given id|inspected target navigated/i.test(error.message || '');
  function enqueue(work) {
    const result = queue.then(work);
    queue = result.catch(() => {});
    return result;
  }
  async function dispose(record) {
    if (!record || record.disposed) return;
    record.disposed = true;
    for (const finish of record.waiters) finish(false);
    record.frame = null;
    clearInterval(record.heartbeat);
    record.client.removeAllListeners('Page.screencastFrame');
    await record.client.send('Page.stopScreencast').catch(() => {});
    await record.client.detach().catch(() => {});
  }
  async function applyGeometry(record) {
    const size = record.page.viewportSize();
    if (!size || !valid(record)) return;
    // Match Playwright's requested CSS viewport on the actual capture session.
    // No OS window or desktop input is involved in this target-local override.
    await record.client.send('Emulation.setDeviceMetricsOverride', {
      width:size.width, height:size.height, screenWidth:size.width,
      screenHeight:size.height, deviceScaleFactor:1, mobile:false,
      dontSetVisibleSize:false
    });
  }
  function repairGeometry(record) {
    if (!valid(record) || record.repairing || record.repairs >= 2 || !record.page.viewportSize()) return;
    record.repairing = true;
    record.repairs++;
    // A native wallet opening can resize the shared Chrome window and affect
    // either surface. Repair only after actual pixel evidence, with a bound.
    applyGeometry(record).catch(() => {}).finally(() => {record.repairing = false;});
  }
  function publish(record, data) {
    if (!valid(record) || data.length > 8 * 1024 * 1024) return false;
    const size = dimensions(record.page);
    const pixels = jpegSize(data);
    // Native extension surfaces can lag behind an emulated viewport. Do not
    // label cropped/old pixels with new dimensions or make them clickable.
    if (!pixels || pixels.width !== size.width || pixels.height !== size.height) {
      record.frame = null;
      record.lastMismatch = Date.now();
      repairGeometry(record);
      return false;
    }
    record.repairs = 0;
    record.lastFrame = Date.now();
    record.frame = {type:'view-frame', pageId:pageId(record.page), epoch:record.epoch, at:record.lastFrame, width:size.width, height:size.height, data};
    onFrame(record.frame);
    for (const finish of record.waiters) finish(true);
    return true;
  }
  function waitForFrame(record) {
    if (!valid(record)) return Promise.resolve(false);
    if (record.frame) return Promise.resolve(true);
    return new Promise(resolve => {
      const finish = value => {clearTimeout(timer);record.waiters.delete(finish);resolve(value);};
      const timer = setTimeout(() => finish(false), 1500);
      record.waiters.add(finish);
    });
  }
  async function capture(record) {
    if (!valid(record) || !record.ready || record.capturing) return waiting();
    record.capturing = true;
    try {
      const shot = await record.client.send('Page.captureScreenshot', {format:'jpeg', quality:88, captureBeyondViewport:false});
      return publish(record, shot.data) ? {ok:true} : record.repairs >= 2 && !record.repairing ? geometryFailure() : waiting();
    } catch (error) {
      if (!valid(record)) return waiting();
      if (transient(error)) return {...waiting(), reconnect:true};
      throw Error('当前网页画面读取失败，请刷新此标签后重试', {cause:error});
    } finally { record.capturing = false; }
  }
  function start() {
    // Metadata notifications and an explicit paint may ask for the same live
    // stream. Reattaching it would interrupt valid pixels for no page change.
    if(valid(current)&&current.ready)return Promise.resolve({ok:true});
    const ownGeneration = ++generation;
    return enqueue(async () => {
      if (ownGeneration !== generation) return waiting();
      const old = current;
      current = null;
      await dispose(old);
      const page = getActive();
      if (ownGeneration !== generation || !enabled() || !page || page.isClosed()) return waiting();
      let record;
      try {
        const client = await context.newCDPSession(page);
        record = {client, page, generation:ownGeneration, epoch:epoch(page), lastFrame:0, lastMismatch:0, repairs:0, repairing:false, ready:false, capturing:false, frame:null, waiters:new Set()};
        if (ownGeneration !== generation || !enabled() || getActive() !== page || page.isClosed()) {
          await dispose(record);
          return waiting();
        }
        current = record;
        // Reapply after navigation/reattachment, including native side panels
        // initialized after the original viewport request.
        await applyGeometry(record);
        client.on('Page.screencastFrame', frame => {
          client.send('Page.screencastFrameAck', {sessionId:frame.sessionId}).catch(() => {});
          if (Date.now() - record.lastFrame >= 35) publish(record, frame.data);
        });
        await client.send('Page.startScreencast', {format:'jpeg', quality:88, maxWidth:2400, maxHeight:1600, everyNthFrame:1});
        if (!valid(record)) {
          await dispose(record);
          if (current === record) current = null;
          return waiting();
        }
        record.ready = true;
        record.heartbeat = setInterval(() => {
          if (valid(record) && Date.now() - record.lastFrame > 3000) capture(record).catch(() => {});
        }, 1000);
        record.heartbeat.unref();
        return {ok:true};
      } catch (error) {
        await dispose(record);
        if (current === record) current = null;
        if (ownGeneration !== generation || page.isClosed() || transient(error)) return waiting();
        throw Error('当前网页画面连接失败，请刷新此标签后重试', {cause:error});
      }
    });
  }
  async function paint() {
    if (!enabled()) return waiting();
    // Observe an in-flight switch before using its session; never capture an old
    // page merely because the new session has not finished attaching yet.
    await queue;
    if (!valid(current) || !current.ready) await start();
    let record = current;
    await waitForFrame(record);
    if (!valid(record)) return waiting();
    // A new tab may have a CDP target before Chromium has a rendered surface.
    // Reuse its actual first frame instead of racing an immediate screenshot.
    if (record.frame && Date.now() - record.frame.at < 750) {
      onFrame(record.frame);
      return {ok:true};
    }
    let result = await capture(record);
    if (result.reconnect) {
      await start();
      record = current;
      await waitForFrame(record);
      if (!valid(record)) return waiting();
      if (record.frame && Date.now() - record.frame.at < 750) {
        onFrame(record.frame);
        return {ok:true};
      }
      result = await capture(record);
      if (result.reconnect) return {ok:false, code:'VIEW_UNAVAILABLE', message:'当前标签暂时无法显示，请刷新或重新打开此标签'};
    }
    return result;
  }
  function stop() {
    generation++;
    const old = current;
    current = null;
    clearInterval(old?.heartbeat);
    return enqueue(() => dispose(old));
  }
  function acceptsFrame(input) {
    return valid(current) && !!current.frame && input.epoch === current.epoch &&
      Number(input.frameAt) >= current.lastMismatch;
  }
  return {start, stop, paint, acceptsFrame};
}
module.exports = {createViewStream};
