"""One-off user-authorized isolated test runtime. No prompts or production changes.

Owner credential is generated into a private local auth.json, never printed.
Refuses existing paths. Inspect preparation.json after any interruption.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import socket
import subprocess
import time
import urllib.request

SOURCE = Path(__file__).resolve().parents[1]
BUILD = Path('/private/var/folders/7_/mc8ys3_j6w3_fp6hxdwnjgkr0000gn/T/opencode/opencode-requirement-build')
TARGET = Path('/Users/liz/agy/projects/DEVSPACE-OPENCODE-REQUIREMENT-E2E-001')
EVIDENCE = Path('/Users/liz/agy/evidence/DEVSPACE_OPENCODE_REQUIREMENT_E2E_20261114')
PROD = Path('/Users/liz/agy/devspace')
HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}))
assert not TARGET.exists() and not EVIDENCE.exists(), 'Inspect prior state; do not replay preparation'
assert (BUILD / 'opencode-task-progress.js').is_file()
assert subprocess.check_output(['opencode', 'service', 'status'], text=True).strip() == 'http://127.0.0.1:49374'
production = json.load(HTTP.open('http://127.0.0.1:7676/healthz', timeout=10))
prod_main = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=PROD, text=True).strip()
EVIDENCE.mkdir(mode=0o700)
report = {'status': 'PREPARING', 'directory': str(TARGET), 'productionBootBefore': production['bootId'], 'productionMainBefore': prod_main,
          'nativePromptsSent': 0, 'realWebGptE2E': 'NOT_RUN', 'autonomousWakeup': 'NOT_ENABLED'}


def save():
    (EVIDENCE / 'preparation.json').write_text(json.dumps(report, indent=2) + '\n')


save()
try:
    TARGET.mkdir(mode=0o700)
    subprocess.run(['git', 'init', '-b', 'main', str(TARGET)], check=True, stdout=subprocess.DEVNULL)
    (TARGET / 'AGENTS.md').write_text('# Isolated OpenCode requirement E2E\n\nOnly work in this dedicated test directory. Follow the full frozen TASK.\nDo not change the test server, credentials, native model, global permissions,\nother projects or production. Do not approve your own work or claim Web GPT\nwoke up. Actual commands and exit codes must be recorded; no fabricated proofs.\n')
    # No parentID: this is a new visible top-level Session, not a delegated agent.
    raw = subprocess.check_output(['opencode', 'api', 'post', '/api/session', '--header', 'x-opencode-directory: ' + str(TARGET),
        '--data', json.dumps({'title': 'DevSpace requirement E2E — awaiting Web GPT', 'location': {'directory': str(TARGET)}})], text=True)
    native = json.loads(raw); native = native.get('data', native)
    assert native['location']['directory'] == str(TARGET) and re.fullmatch(r'ses_[A-Za-z0-9]+', native['id'])
    report.update(sessionId=native['id'], model=native.get('model'), agent=native.get('agent'))
    save()
    runtime = EVIDENCE / 'runtime'; runtime.mkdir()
    shutil.copytree(BUILD, runtime / 'dist')
    shutil.copy2(SOURCE / 'package.json', runtime / 'package.json')
    (runtime / 'node_modules').symlink_to(PROD / 'node_modules', target_is_directory=True)
    report['buildHashes'] = {str(p.relative_to(runtime)): hashlib.sha256(p.read_bytes()).hexdigest()
                             for p in (runtime / 'dist').rglob('*.js')}
    cfg = EVIDENCE / 'config'; cfg.mkdir(mode=0o700)
    auth = cfg / 'auth.json'
    fd = os.open(auth, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    with os.fdopen(fd, 'w') as stream:
        json.dump({'ownerToken': secrets.token_urlsafe(32)}, stream)
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0)); port = sock.getsockname()[1]
    log = EVIDENCE / 'tunnel.log'
    with log.open('w') as stream:
        tunnel = subprocess.Popen(['cloudflared', 'tunnel', '--url', f'http://127.0.0.1:{port}', '--no-autoupdate'],
            stdout=stream, stderr=stream, start_new_session=True)
    report.update(tunnelPid=tunnel.pid, port=port); save()
    endpoint = None
    for _ in range(120):
        match = re.search(r'https://[a-z0-9-]+\.trycloudflare\.com', log.read_text())
        if match:
            endpoint = match.group(0); break
        assert tunnel.poll() is None, 'Isolated tunnel exited; inspect private log'
        time.sleep(.5)
    assert endpoint, 'No isolated tunnel URL; inspect preparation before retry'
    config = {'host': '127.0.0.1', 'port': port, 'publicBaseUrl': endpoint, 'allowedRoots': [str(TARGET)],
              'stateDir': str(EVIDENCE / 'state'), 'worktreeRoot': str(EVIDENCE / 'worktrees'), 'widgets': 'off', 'toolMode': 'full'}
    (cfg / 'config.json').write_text(json.dumps(config, indent=2) + '\n')
    env = {k: v for k, v in os.environ.items() if not k.startswith('DEVSPACE_')}
    env.update(DEVSPACE_CONFIG_DIR=str(cfg), DEVSPACE_STATE_DIR=str(EVIDENCE / 'state'), DEVSPACE_AGENT_DIR=str(EVIDENCE / 'agent'),
               DEVSPACE_ALLOWED_ROOTS=str(TARGET), DEVSPACE_SKILLS='false', DEVSPACE_WIDGETS='off',
               DEVSPACE_OPENCODE_TEST_SESSION_ID=native['id'], DEVSPACE_OPENCODE_TEST_DIRECTORY=str(TARGET),
               DEVSPACE_OPENCODE_TEST_BASE_URL='http://127.0.0.1:49374', HOST='127.0.0.1', PORT=str(port),
               DEVSPACE_PUBLIC_BASE_URL=endpoint)
    with (EVIDENCE / 'server.log').open('w') as stream:
        server = subprocess.Popen([shutil.which('node'), str(runtime / 'dist/cli.js'), 'serve'], cwd=runtime, env=env,
                                  stdout=stream, stderr=stream, start_new_session=True)
    report.update(serverPid=server.pid, mcpUrl=endpoint + '/mcp',
                  launchEnvironment={k:v for k,v in env.items() if k.startswith('DEVSPACE_') or k in ['HOST','PORT']}); save()
    for _ in range(120):
        try:
            health = json.load(HTTP.open(f'http://127.0.0.1:{port}/healthz', timeout=2)); break
        except OSError:
            assert server.poll() is None, 'Isolated service exited; inspect private server.log'
            time.sleep(.5)
    else:
        raise RuntimeError('No isolated health response')
    assert 'opencode-requirement-progress-v1+' in health['schemaRevision']
    public = json.loads(subprocess.check_output(['curl', '--fail', '--silent', '--show-error', '--noproxy', '*',
                                               '--retry', '6', '--retry-delay', '2', endpoint + '/healthz'], text=True))
    assert public['bootId'] == health['bootId']
    after = json.load(HTTP.open('http://127.0.0.1:7676/healthz', timeout=10))
    assert after['bootId'] == production['bootId'] and after['schemaFingerprint'] == production['schemaFingerprint']
    assert subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=PROD, text=True).strip() == prod_main
    report.update(status='ISOLATED_RUNTIME_READY_TARGET_VISIBILITY_AND_WEBGPT_AUTH_PENDING', bootId=health['bootId'],
                  schemaFingerprint=health['schemaFingerprint'], productionUnchanged=True, ownerCredentialFile=str(auth))
except Exception as error:
    report.update(status='INCOMPLETE_INSPECT_BEFORE_RETRY', error=str(error))
    raise
finally:
    save()
print(json.dumps({k: v for k, v in report.items() if k != 'buildHashes'}, indent=2))
