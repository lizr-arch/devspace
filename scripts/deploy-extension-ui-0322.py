"""One-off, narrow 0.3.22 deployment. No git, credentials, grants or chat mutations."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import time
import urllib.request
import zipfile
import argparse

parser = argparse.ArgumentParser()
parser.add_argument('--version', choices=['0.3.22', '0.3.23'], default='0.3.22')
VERSION = parser.parse_args().version
TAG = VERSION.replace('.', '')

SOURCE = Path(__file__).resolve().parents[1]
PROD = Path('/Users/liz/agy/devspace')
BUILD = Path(f'/private/var/folders/7_/mc8ys3_j6w3_fp6hxdwnjgkr0000gn/T/opencode/devspace-extension-{TAG}-build')
EVIDENCE = Path(f'/Users/liz/agy/evidence/DEVSPACE_EXTENSION_{TAG}_20261113')
STATE = Path('/Users/liz/.local/share/devspace')
HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def get(path):
    with HTTP.open('http://127.0.0.1:7676' + path, timeout=5) as response:
        return json.load(response)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def idle():
    monitor = get('/monitor/api')
    assert monitor['jobs']['active'] == 0, 'Active jobs: do not deploy'
    assert monitor['requests']['http']['inFlight'] == 0, 'Active HTTP requests'
    assert monitor['requests']['mcp']['inFlight'] == 0, 'Active MCP requests'
    db = sqlite3.connect((STATE / 'coach-review-events.sqlite').as_uri() + '?mode=ro', uri=True)
    try:
        active = db.execute("SELECT count(*) FROM coach_agent_runs WHERE state='RUNNING'").fetchone()[0]
        assert active == 0, 'Active Codex agent runs'
    finally:
        db.close()
    rows = subprocess.check_output(['ps', '-axo', 'pid=,ppid='], text=True).splitlines()
    assert not any(int(row.split()[1]) == monitor['process']['pid'] for row in rows), 'Service child processes require review'
    return {'bootId': monitor['service']['bootId'], 'pid': monitor['process']['pid'],
            'jobsActive': 0, 'codexRunsActive': 0, 'httpInFlight': 0, 'mcpInFlight': 0}


def restart(old_boot):
    subprocess.run(['launchctl', 'kill', 'SIGTERM', f'gui/{os.getuid()}/com.liz.devspace'], check=True)
    for _ in range(60):
        try:
            health = get('/healthz')
            if health.get('ok') and health['bootId'] != old_boot:
                return {'ok': True, 'bootId': health['bootId'], 'tools': health['tools'],
                        'schemaFingerprint': health['schemaFingerprint']}
        except (OSError, ValueError):
            pass
        time.sleep(0.5)
    raise RuntimeError('Service did not return healthy with a new boot ID')


def replace(source, target):
    # Atomic per file, preserving the existing unpacked extension path/identity.
    temp = target.with_name(target.name + '.extension-0322-new')
    assert not temp.exists(), f'Unexpected temporary file: {temp}'
    shutil.copy2(source, temp)
    os.replace(temp, target)


assert not EVIDENCE.exists(), 'Evidence already exists; inspect prior operation instead of replaying'
assert json.loads((SOURCE / 'coach-browser-extension/manifest.json').read_text())['version'] == VERSION
files = {str(p.relative_to(SOURCE)): p for p in sorted((SOURCE / 'coach-browser-extension').iterdir()) if p.is_file()}
files['src/managed-coach-sidecar.ts'] = SOURCE / 'src/managed-coach-sidecar.ts'
files['dist/managed-coach-sidecar.js'] = BUILD / 'managed-coach-sidecar.js'
tracked = [name for name in files if not name.startswith('dist/')]
if VERSION == '0.3.23':
    previous = json.loads(Path('/Users/liz/agy/evidence/DEVSPACE_EXTENSION_0322_20261113/deployment.json').read_text())
    for name in files:
        assert digest(PROD / name) == previous['files'][name]['after'], 'Production changed since authorized deployment: ' + name
else:
    assert not subprocess.check_output(['git', 'status', '--porcelain', '--', *tracked], cwd=PROD, text=True).strip(), 'Production target contains WIP'
preflight = idle()
EVIDENCE.mkdir(mode=0o700)
backup, release = EVIDENCE / 'backup', EVIDENCE / 'release'
backup.mkdir(mode=0o700)
release.mkdir(mode=0o700)
manifest = {'version': VERSION, 'preflight': preflight, 'files': {}, 'status': 'PREPARED'}
for name, source in files.items():
    target = PROD / name
    assert target.is_file() and not target.is_symlink(), name
    for folder, origin in [(backup, target), (release, source)]:
        dest = folder / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(origin, dest)
    manifest['files'][name] = {'before': digest(target), 'after': digest(source)}
# Consistent schema/data backup, private directory. Never back up or print tokens.
receipt = STATE / 'coach-delivery-receipts.sqlite'
db = sqlite3.connect(receipt.as_uri() + '?mode=ro', uri=True)
snapshot = sqlite3.connect(backup / 'coach-delivery-receipts.sqlite')
try:
    db.backup(snapshot)
finally:
    snapshot.close()
    db.close()
os.chmod(backup / 'coach-delivery-receipts.sqlite', 0o600)
with zipfile.ZipFile(EVIDENCE / f'devspace-coach-{VERSION}.zip', 'x', compression=zipfile.ZIP_DEFLATED) as archive:
    for path in sorted((release / 'coach-browser-extension').iterdir()):
        archive.write(path, 'coach-browser-extension/' + path.name)
manifest['extensionZipSha256'] = digest(EVIDENCE / f'devspace-coach-{VERSION}.zip')
report = EVIDENCE / 'deployment.json'
report.write_text(json.dumps(manifest, indent=2) + '\n')
idle()  # Recheck immediately before changing production code.
changed = []
try:
    for name in files:
        assert digest(PROD / name) == manifest['files'][name]['before'], 'Concurrent production change: ' + name
        if manifest['files'][name]['before'] != manifest['files'][name]['after']:
            replace(release / name, PROD / name)
            changed.append(name)
    idle()
    manifest['healthAfter'] = restart(preflight['bootId'])
    for name in files:
        assert digest(PROD / name) == manifest['files'][name]['after'], name
    manifest['status'] = 'FILES_DEPLOYED_SERVICE_RESTARTED_BROWSER_RELOAD_PENDING'
except Exception:
    for name in reversed(changed):
        assert digest(PROD / name) == manifest['files'][name]['after'], 'Concurrent change blocks rollback: ' + name
        replace(backup / name, PROD / name)
    manifest['status'] = 'CODE_ROLLED_BACK_CHECK_SERVICE'
    raise
finally:
    report.write_text(json.dumps(manifest, indent=2) + '\n')
print(json.dumps({'status': manifest['status'], 'version': manifest['version'],
                  'changedFiles': changed, 'evidence': str(EVIDENCE), 'healthAfter': manifest.get('healthAfter')}, indent=2))
