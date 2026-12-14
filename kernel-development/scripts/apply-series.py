"""Apply only the reviewed SATLOOT patches to the isolated pinned checkout."""
import hashlib
import json
from pathlib import Path
import subprocess
from datetime import datetime, timezone

ROOT = Path(__file__).resolve().parent.parent
import sys
if len(sys.argv) != 2: raise SystemExit('Usage: python apply-series.py <chromium-src>')
SOURCE = Path(sys.argv[1]).resolve(strict=True)
COMMIT = 'd0c02bfad08ec92a6ffcf989e53cd995e6381a4c'
SERIES = [
    'patches/0001-device-caps-v1.patch',
    'patches/0002-fixed-timezone-v1.patch',
    'canvas-readout/patches/0003-native-canvas-readout-v1.patch',
    'canvas-readout/patches/0004-native-canvas-png-v1.patch',
    'canvas-readout/patches/0005-native-canvas-exceptions-v1.patch',
    'canvas-readout/patches/0006-native-canvas-placeholder-v1.patch',
    'font-policy/patches/0001-private-collection-builder.patch',
    'font-policy/patches/0002-wire-browser-font-pack.patch',
    'font-policy/patches/0003-font-pack-smoke-target.patch',
    'gpu-privacy/patches/0001-gpu-identity-reduction.patch',
    'gpu-privacy/patches/0002-preserve-subgroup-capabilities.patch',
    'audio-readout/patches/0001-native-offline-audio.patch',
    'audio-readout/patches/0002-offline-audio-switch-integration.patch',
    'canvas-readout/patches/0007-native-webgl-readpixels-v1.patch',
    'screen-privacy/patches/0001-native-screen-size-privacy.patch',
    'screen-privacy/patches/0002-screen-detached-and-detailed-safety.patch',
    'canvas-readout/patches/0008-native-webgl-png-v1.patch',
    'native-buffer-safety/0001-bounded-native-parsers.patch',
    'font-policy/patches/0004-bounded-font-digest-hex.patch',
    'font-policy/patches/0005-symbols-and-math-private-assets.patch',
    'canvas-readout/patches/0009-out-of-line-readback-interface.patch',
    'font-policy/patches/0006-font-asset-struct-syntax.patch',
    'opaque-origin-review/patches/0001-privacy-opaque-precursor-attribution.patch',
    'device-memory-consistency/patches/0001-shared-memory-disclosure-cap.patch',
    'screen-privacy/patches/0003-css-execution-context-origin.patch',
    'audio-readout/patches/0003-safe-audio-bitcast.patch',
    'font-policy/patches/0007-font-data-wrl-include.patch',
    'virtual-hardware/patches/0001-virtual-hardware-v1.patch',
    'virtual-hardware/patches/0002-value-index-policy.patch',
    'proxy-dns/patches/0001-network-service-proxy-dns.patch',
]
def git(*args):
    return subprocess.check_output(['git', '-C', str(SOURCE), *args], text=True)
if git('rev-parse', 'HEAD').strip() != COMMIT:
    raise RuntimeError('Refuse to apply to a different source revision')
state_path = ROOT/'artifacts'/'applied-series.json'
state_path.parent.mkdir(exist_ok=True)
series_lock = json.loads((ROOT/'series.json').read_text(encoding='utf-8'))
if series_lock['sourceCommit'] != COMMIT or series_lock['applied'] != [{'path':r, 'sha256':hashlib.sha256((ROOT/r).read_bytes()).hexdigest()} for r in SERIES]:
    raise RuntimeError('Patch set does not match series.json')
state = json.loads(state_path.read_text(encoding='utf-8')) if state_path.exists() else {
    'sourceCommit': COMMIT, 'checkout': str(SOURCE), 'applied': [], 'compiled': False,
    'userProfilesAccessed': False}
if state['sourceCommit'] != COMMIT or state['checkout'] != str(SOURCE):
    raise RuntimeError('Existing patch receipt belongs to another checkout')
applied = {item['path']: item for item in state['applied']}
state['seriesComplete'] = False
state_path.write_text(json.dumps(state, indent=2)+'\n', encoding='utf-8')
for relative in SERIES:
    patch = ROOT/relative
    digest = hashlib.sha256(patch.read_bytes()).hexdigest()
    if relative in applied:
        if digest != applied[relative]['sha256']:
            raise RuntimeError('Applied patch changed; create an explicit delta instead: '+relative)
        continue
    git('apply', '--check', str(patch))
    git('apply', str(patch))
    state['applied'].append({'path': relative, 'sha256': digest})
    state['at'] = datetime.now(timezone.utc).isoformat()
    state_path.write_text(json.dumps(state, indent=2)+'\n', encoding='utf-8')
    print('Applied '+relative, flush=True)
state['seriesComplete'] = True
state_path.write_text(json.dumps(state, indent=2)+'\n', encoding='utf-8')
print(json.dumps({'patches': len(state['applied']), 'compiled': False, 'receipt': str(state_path)}))
