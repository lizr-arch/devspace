"""One-off pinned release. Never restore DBs, reset Git, or replay notifications."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import time
import urllib.request

parser = argparse.ArgumentParser()
parser.add_argument('--expected-release', required=True)
args = parser.parse_args()
SOURCE = Path(__file__).resolve().parents[1]
PROD = Path('/Users/liz/agy/devspace')
STATE = Path('/Users/liz/.local/share/devspace')
BUILD = Path('/private/var/folders/7_/mc8ys3_j6w3_fp6hxdwnjgkr0000gn/T/opencode/requirement-progress-build')
EVIDENCE = Path('/Users/liz/agy/evidence/DEVSPACE_EXTENSION_0325_20261114')
BASE = '43c3acf195ebc7ef3e944059dbb5e1b0fddf7010'
MODULES = ['coach-requirements', 'coach-review-events', 'codex-agent-runner', 'managed-coach-sidecar',
           'server/server-helpers', 'server/server-types', 'server/tools-codex-agent', 'server/tools-codex-app']
TABLES = {'coach_requirements', 'coach_requirement_links', 'coach_requirement_changes'}
DATABASES = ['coach-review-events.sqlite', 'coach-delivery-receipts.sqlite']
HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def git(root, *words):
    return subprocess.check_output(['git', *words], cwd=root, text=True).strip()


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def get(path):
    with HTTP.open('http://127.0.0.1:7676' + path, timeout=5) as response:
        return json.load(response)


def fingerprint(name):
    with sqlite3.connect((STATE / name).as_uri() + '?mode=ro', uri=True) as db:
        db.execute('PRAGMA query_only=ON')
        db.execute('BEGIN')
        result = {}
        for (table,) in db.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"):
            rows = sorted(json.dumps(row, separators=(',', ':'), default=str)
                          for row in db.execute('SELECT * FROM "' + table + '"').fetchall())
            result[table] = {'count': len(rows), 'sha256': hashlib.sha256('\n'.join(rows).encode()).hexdigest()}
        return result


def untracked():
    return {p: sha(PROD / p) for p in git(PROD, 'ls-files', '--others', '--exclude-standard').splitlines()}


def idle():
    m = get('/monitor/api')
    assert m['jobs']['active'] == 0, 'Active jobs'
    assert m['requests']['http']['inFlight'] == m['requests']['mcp']['inFlight'] == 0, 'Active requests'
    with sqlite3.connect((STATE / DATABASES[0]).as_uri() + '?mode=ro', uri=True) as db:
        assert db.execute("SELECT count(*) FROM coach_agent_runs WHERE state='RUNNING'").fetchone()[0] == 0, 'Active Agent runs'
    rows = subprocess.check_output(['ps', '-axo', 'pid=,ppid='], text=True).splitlines()
    assert not any(int(row.split()[1]) == m['process']['pid'] for row in rows), 'Service has children'
    return {'bootId': m['service']['bootId'], 'pid': m['process']['pid'], 'activeJobs': 0, 'inFlight': 0}


assert len(args.expected_release) == 40 and all(c in '0123456789abcdef' for c in args.expected_release)
assert not EVIDENCE.exists(), 'Prior operation exists; inspect deployment.json, never replay blindly'
assert git(SOURCE, 'rev-parse', 'HEAD') == args.expected_release
assert not git(SOURCE, 'status', '--porcelain', '--untracked-files=no')
assert git(PROD, 'branch', '--show-current') == 'main' and git(PROD, 'rev-parse', 'HEAD') == BASE
assert not git(PROD, 'status', '--porcelain', '--untracked-files=no')
assert not git(SOURCE, 'diff', BASE, 'HEAD', '--', 'package-lock.json')
for key in ['dependencies', 'devDependencies']:
    assert json.loads((SOURCE / 'package.json').read_text())[key] == json.loads((PROD / 'package.json').read_text())[key]
assert json.loads((SOURCE / 'coach-browser-extension/manifest.json').read_text())['version'] == '0.3.25'
prior = json.loads(Path('/Users/liz/agy/evidence/DEVSPACE_EXTENSION_0324_20261113/deployment.json').read_text())
for name, entry in prior['files'].items():
    assert sha(PROD / name) == entry['after'], 'Production drift: ' + name
# Verify the entire isolated JS build, not only imports one level deep.
changed = {str(p.relative_to(BUILD)) for p in BUILD.rglob('*.js')
           if not (PROD / 'dist' / p.relative_to(BUILD)).exists() or p.read_bytes() != (PROD / 'dist' / p.relative_to(BUILD)).read_bytes()}
assert changed == {m + '.js' for m in MODULES}, ('Unexpected compiled delta', sorted(changed))
files = {str(p.relative_to(SOURCE)): p for p in sorted((SOURCE / 'coach-browser-extension').iterdir()) if p.is_file()}
for module in MODULES:
    files['src/' + module + '.ts'] = SOURCE / 'src' / (module + '.ts')
    files['dist/' + module + '.js'] = BUILD / (module + '.js')
assert all(p.is_file() and not p.is_symlink() for p in files.values())
preflight = idle()
health_before = get('/healthz')
token_before = sha(STATE / 'coach-pairing-token')
untracked_before = untracked()
before = {name: fingerprint(name) for name in DATABASES}
assert not TABLES.intersection(before[DATABASES[0]]), 'Unexpected pre-existing requirement tables; review before deployment'
EVIDENCE.mkdir(mode=0o700)
report = {'version': '0.3.25', 'sourceCommit': args.expected_release, 'mainBefore': BASE,
          'status': 'BACKUP_PREPARING', 'preflight': preflight, 'files': {}, 'dataBefore': before,
          'untrackedBefore': untracked_before}


def save():
    (EVIDENCE / 'deployment.json').write_text(json.dumps(report, indent=2) + '\n')


save()
try:
    for name, source in files.items():
        target = PROD / name
        assert not target.is_symlink(), name
        old = sha(target) if target.exists() else None
        if old:
            backup = EVIDENCE / 'backup' / name
            backup.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(target, backup)
        release = EVIDENCE / 'release' / name
        release.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, release)
        report['files'][name] = {'before': old, 'after': sha(source)}
    for name in DATABASES:
        target = EVIDENCE / 'backup' / name
        with sqlite3.connect((STATE / name).as_uri() + '?mode=ro', uri=True) as db:
            snapshot = sqlite3.connect(target)
            try:
                db.backup(snapshot)
            finally:
                snapshot.close()
        target.chmod(0o600)
    report['status'] = 'BACKUP_COMPLETE_MERGE_PENDING'
    save()
    idle()
    assert git(PROD, 'rev-parse', 'HEAD') == BASE and not git(PROD, 'status', '--porcelain', '--untracked-files=no')
    assert untracked() == untracked_before
    assert {name: fingerprint(name) for name in DATABASES} == before, 'Concurrent store activity'
    for name, entry in report['files'].items():
        assert (sha(PROD / name) if (PROD / name).exists() else None) == entry['before'], name
    subprocess.run(['git', 'merge', '--no-ff', args.expected_release, '-m', 'Merge user requirement progress 0.3.25'], cwd=PROD, check=True)
    report['mergeCommit'] = git(PROD, 'rev-parse', 'HEAD')
    report['status'] = 'MERGED_RUNTIME_DEPLOY_PENDING'
    save()
    idle()
    for name, entry in report['files'].items():
        target = PROD / name
        if name.startswith('dist/'):
            assert (sha(target) if target.exists() else None) == entry['before'], name
            temp = target.with_name(target.name + '.0325-new')
            assert not temp.exists()
            shutil.copy2(EVIDENCE / 'release' / name, temp)
            os.replace(temp, target)
        else:
            assert sha(target) == entry['after'], name
    report['status'] = 'FILES_DEPLOYED_RESTART_PENDING'
    save()
    current = idle()
    subprocess.run(['launchctl', 'kill', 'SIGTERM', f'gui/{os.getuid()}/com.liz.devspace'], check=True)
    for _ in range(60):
        try:
            health = get('/healthz')
            if health['ok'] and health['bootId'] != current['bootId']:
                break
        except (OSError, ValueError):
            pass
        time.sleep(.5)
    else:
        raise RuntimeError('No healthy new boot')
    assert health['tools'] == health_before['tools'] + 3
    assert health['schemaFingerprint'] != health_before['schemaFingerprint']
    report['healthAfter'] = {k: health[k] for k in ['ok', 'bootId', 'tools', 'schemaFingerprint']}
    assert sha(STATE / 'coach-pairing-token') == token_before
    assert untracked() == untracked_before
    assert not git(PROD, 'status', '--porcelain', '--untracked-files=no')
    for name, entry in report['files'].items():
        assert sha(PROD / name) == entry['after'], name
    after = {name: fingerprint(name) for name in DATABASES}
    for name in DATABASES:
        assert {table: after[name][table] for table in before[name]} == before[name], 'Historical data drift: inspect, never restore DB'
        added = set(after[name]) - set(before[name])
        assert added == (TABLES if name == DATABASES[0] else set()), 'Unexpected tables'
        assert all(after[name][table]['count'] == 0 for table in added), 'Unexpected requirement seeding'
    report.update(status='DEPLOYED_BROWSER_RELOAD_PENDING', dataAfter=after, pairingTokenUnchanged=True,
                  historicalDataUnchanged=True, unrelatedUntrackedPreserved=True, newRequirementTablesEmpty=True,
                  noPush=True, noArchiveDeleteReplay=True)
except Exception as error:
    report.update(status='INCOMPLETE_INSPECT_BEFORE_RETRY', error=str(error))
    raise
finally:
    save()
print(json.dumps({k: report[k] for k in ['status', 'version', 'sourceCommit', 'mergeCommit', 'healthAfter',
    'historicalDataUnchanged', 'pairingTokenUnchanged', 'newRequirementTablesEmpty']}, indent=2))
