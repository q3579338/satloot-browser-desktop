// Compiled into the generated MV3 closure, never installed on the page global.
// An inherited Window has a real security origin even when Location.origin is
// "null". Opaque origins have no stable, verifiable site key and stay native.
function fingerprintOrigin(exceptions) {
  'use strict';
  try {
    const protocol = location.protocol;
    if (!['http:', 'https:', 'about:', 'blob:'].includes(protocol)) return null;
    const value = globalThis.origin;
    if (typeof value !== 'string' || !/^https?:\/\//.test(value)) return null;
    const source = new URL(value);
    if (source.origin !== value || source.username || source.password) return null;
    if (protocol === 'about:') {
      if (!['blank', 'srcdoc'].includes(new URL(location.href).pathname)) return null;
    } else if (location.origin !== value) return null;
    const host = source.hostname.toLowerCase().replace(/\.$/, '');
    if (exceptions.some(excluded => host === excluded || host.endsWith('.' + excluded))) return null;
    return value;
  } catch {
    return null;
  }
}
