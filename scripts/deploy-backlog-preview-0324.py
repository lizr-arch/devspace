"""Pinned, one-off local merge/deployment; no notifications, archive or DB writes."""
import argparse
import hashlib
import json
import os
import re
from pathlib import Path
import shutil
import sqlite3
import subprocess
import time
import urllib.request
import zipfile

parser = argparse.ArgumentParser()
parser.add_argument('--expected-release', required=True)
args = parser.parse_args()
SOURCE = Path(__file__).resolve().parents[1]
PROD = Path('/Users/liz/agy/devspace')
STATE = Path('/Users/liz/.local/share/devspace')
BUILD = Path('/private/var/folders/7_/mc8ys3_j6w3_fp6hxdwnjgkr0000gn/T/opencode/devspace-backlog-release-0324-build')
EVIDENCE = Path('/Users/liz/agy/evidence/DEVSPACE_EXTENSION_0324_20261113')
BASE = '1009586a34c1f82d1adb6748e70cab4dd63be8ae'
HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def git(root, *words):
    return subprocess.check_output(['git', *words], cwd=root, text=True).strip()


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def public_get(path):
    with HTTP.open('http://127.0.0.1:7676' + path, timeout=5) as response:
        return json.load(response)


def idle():
    m = public_get('/monitor/api')
    assert m['jobs']['active'] == 0, 'Active jobs'
    assert m['requests']['http']['inFlight'] == 0, 'Active HTTP requests'
    assert m['requests']['mcp']['inFlight'] == 0, 'Active MCP requests'
    with sqlite3.connect((STATE / 'coach-review-events.sqlite').as_uri() + '?mode=ro', uri=True) as db:
        assert db.execute("SELECT count(*) FROM coach_agent_runs WHERE state='RUNNING'").fetchone()[0] == 0, 'Active Agent runs'
    children = subprocess.check_output(['ps', '-axo', 'pid=,ppid='], text=True).splitlines()
    assert not any(int(row.split()[1]) == m['process']['pid'] for row in children), 'Service has child processes'
    return {'bootId': m['service']['bootId'], 'pid': m['process']['pid'], 'activeJobs': 0, 'activeAgentRuns': 0, 'inFlight': 0}


def restart(old):
    subprocess.run(['launchctl', 'kill', 'SIGTERM', f'gui/{os.getuid()}/com.liz.devspace'], check=True)
    for _ in range(60):
        try:
            h = public_get('/healthz')
            if h['ok'] and h['bootId'] != old:
                return h
        except (OSError, ValueError):
            pass
        time.sleep(.5)
    raise RuntimeError('No healthy new service boot')


def data_fingerprint(name):
    # Hash logical rows, including WAL; never export packet bodies or grant nonces.
    with sqlite3.connect((STATE / name).as_uri() + '?mode=ro', uri=True) as db:
        db.execute('PRAGMA query_only=ON')
        db.execute('BEGIN')
        tables = [r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")]
        state = {}
        for table in tables:
            records = db.execute('SELECT * FROM "' + table + '"').fetchall()
            encoded = sorted(json.dumps(row, separators=(',', ':'), default=str) for row in records)
            state[table] = {'count': len(records), 'sha256': hashlib.sha256('\n'.join(encoded).encode()).hexdigest()}
        return state


def untracked():
    return {name: digest(PROD / name) for name in git(PROD, 'ls-files', '--others', '--exclude-standard').splitlines()}


def replace(source, target):
    temp = target.with_name(target.name + '.0324-new')
    assert not temp.exists() and not target.is_symlink(), str(target)
    shutil.copy2(source, temp)
    os.replace(temp, target)


assert len(args.expected_release) == 40 and all(c in '0123456789abcdef' for c in args.expected_release)
assert not EVIDENCE.exists(), 'Prior operation exists: inspect instead of replay'
assert git(SOURCE, 'rev-parse', 'HEAD') == args.expected_release
assert not git(SOURCE, 'status', '--porcelain', '--untracked-files=no'), 'Candidate tracked WIP'
assert git(PROD, 'branch', '--show-current') == 'main'
assert git(PROD, 'rev-parse', 'HEAD') == BASE, 'Main moved: re-review'
assert not git(PROD, 'status', '--porcelain', '--untracked-files=no'), 'Production tracked WIP'
assert not git(SOURCE, 'diff', BASE, 'HEAD', '--', 'package-lock.json'), 'Dependency lock change'
before_package = json.loads(git(PROD, 'show', 'HEAD:package.json'))
after_package = json.loads((SOURCE / 'package.json').read_text())
for key in ['dependencies', 'devDependencies']:
    assert before_package[key] == after_package[key], 'Dependency map change'
assert json.loads((SOURCE / 'coach-browser-extension/manifest.json').read_text())['version'] == '0.3.24'
prior = json.loads(Path('/Users/liz/agy/evidence/DEVSPACE_EXTENSION_0323_20261113/deployment.json').read_text())
for name, record in prior['files'].items():
    assert digest(PROD / name) == record['after'], 'Production deployment drift: ' + name

files = {str(p.relative_to(SOURCE)): p for p in sorted((SOURCE / 'coach-browser-extension').iterdir()) if p.is_file()}
for name in ['managed-coach-sidecar', 'coach-notification-backlog']:
    files['src/' + name + '.ts'] = SOURCE / 'src' / (name + '.ts')
    files['dist/' + name + '.js'] = BUILD / (name + '.js')
assert all(p.is_file() and not p.is_symlink() for p in files.values())
for module in ['managed-coach-sidecar.js', 'coach-notification-backlog.js']:
    for relative in re.findall(r'from [\"\'](\./[^\"\']+)[\"\']', (BUILD / module).read_text()):
        name = 'dist/' + relative[2:]
        if name not in files:
            assert digest(BUILD / relative[2:]) == digest(PROD / name), 'Runtime dependency drift: ' + name
preflight = idle()
original_untracked = untracked()
pair_before = digest(STATE / 'coach-pairing-token')
databases = ['coach-review-events.sqlite', 'coach-delivery-receipts.sqlite']
data_before = {name: data_fingerprint(name) for name in databases}
EVIDENCE.mkdir(mode=0o700)
backup, release = EVIDENCE / 'backup', EVIDENCE / 'release'
backup.mkdir(mode=0o700)
release.mkdir(mode=0o700)
report = {'version': '0.3.24', 'sourceCommit': args.expected_release, 'mainBefore': BASE,
          'preflight': preflight, 'status': 'BACKUP_PREPARING', 'files': {}}
report_path = EVIDENCE / 'deployment.json'


def save():
    report_path.write_text(json.dumps(report, indent=2) + '\n')


for name, source in files.items():
    target = PROD / name
    assert not target.is_symlink(), name
    exists = target.exists()
    if exists:
        assert target.is_file(), name
        dest = backup / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(target, dest)
    dest = release / name
    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(source, dest)
    report['files'][name] = {'before': digest(target) if exists else None, 'after': digest(source)}
# Consistent private snapshots for evidence only, never restored to production.
for name in databases:
    with sqlite3.connect((STATE / name).as_uri() + '?mode=ro', uri=True) as db:
        snapshot = sqlite3.connect(backup / name)
        try:
            db.backup(snapshot)
        finally:
            snapshot.close()
    (backup / name).chmod(0o600)
with zipfile.ZipFile(EVIDENCE / 'devspace-coach-0.3.24.zip', 'x', compression=zipfile.ZIP_DEFLATED) as archive:
    for file in sorted((release / 'coach-browser-extension').iterdir()):
        archive.write(file, 'coach-browser-extension/' + file.name)
report['extensionZipSha256'] = digest(EVIDENCE / 'devspace-coach-0.3.24.zip')
report['dataBefore'] = data_before
report['untrackedBefore'] = original_untracked
report['status'] = 'BACKUP_COMPLETE_MERGE_PENDING'
save()
merged = False
try:
    idle()
    assert git(PROD, 'rev-parse', 'HEAD') == BASE
    assert not git(PROD, 'status', '--porcelain', '--untracked-files=no')
    assert untracked() == original_untracked
    for name, record in report['files'].items():
        target = PROD / name
        assert (digest(target) if target.exists() else None) == record['before'], 'Concurrent code change: ' + name
    subprocess.run(['git', 'merge', '--no-ff', args.expected_release, '-m', 'Merge read-only notification backlog and archive preview 0.3.24'], cwd=PROD, check=True)
    merged = True
    report['mergeCommit'] = git(PROD, 'rev-parse', 'HEAD')
    report['status'] = 'MERGED_RUNTIME_DEPLOY_PENDING'
    save()
    for name, record in report['files'].items():
        target = PROD / name
        if not name.startswith('dist/'):
            assert digest(target) == record['after'], 'Merged source mismatch: ' + name
        else:
            assert (digest(target) if target.exists() else None) == record['before'], 'Runtime drift: ' + name
    idle()
    for name in files:
        if name.startswith('dist/'):
            replace(release / name, PROD / name)
    report['status'] = 'FILES_DEPLOYED_RESTART_PENDING'
    save()
    current = idle()
    health = restart(current['bootId'])
    report['healthAfter'] = {k: health[k] for k in ['ok', 'bootId', 'tools', 'schemaFingerprint']}
    assert digest(STATE / 'coach-pairing-token') == pair_before, 'Unexpected token rotation'
    for name, record in report['files'].items():
        assert digest(PROD / name) == record['after'], 'Deployment mismatch: ' + name
    assert untracked() == original_untracked, 'Unrelated untracked changes'
    assert not git(PROD, 'status', '--porcelain', '--untracked-files=no'), 'Tracked production drift'
    report['dataAfter'] = {name: data_fingerprint(name) for name in databases}
    assert report['dataAfter'] == data_before, 'Store changed: inspect, never restore old data'
    report.update(status='DEPLOYED_BROWSER_RELOAD_PENDING', pairingTokenUnchanged=True,
                  eventReviewRunReceiptGrantDataUnchanged=True, unrelatedUntrackedPreserved=True,
                  noPush=True, noArchiveDeleteReplay=True)
except Exception as error:
    report['error'] = str(error)
    report['status'] = 'INCOMPLETE_INSPECT_BEFORE_RETRY'
    # Never reset Git or restore DBs. If merge already succeeded, retain its
    # identity and stop for diagnosis; all previous runtime bytes are backed up.
    report['merged'] = merged
    raise
finally:
    save()
print(json.dumps({k: report[k] for k in ['version', 'status', 'sourceCommit', 'mergeCommit', 'healthAfter',
    'pairingTokenUnchanged', 'eventReviewRunReceiptGrantDataUnchanged', 'unrelatedUntrackedPreserved']}, indent=2))
