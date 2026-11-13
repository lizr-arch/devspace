"""Read-only production smoke. No token output, grant creation or chat sends."""
import json
from pathlib import Path
import sqlite3
import subprocess
import urllib.error
import urllib.request
import argparse

parser = argparse.ArgumentParser()
parser.add_argument('--version', choices=['0.3.22', '0.3.23'], default='0.3.22')
tag = parser.parse_args().version.replace('.', '')
ROOT = Path(f'/Users/liz/agy/evidence/DEVSPACE_EXTENSION_{tag}_20261113')
STATE = Path('/Users/liz/.local/share/devspace')
HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}))
pair = json.loads((STATE / 'coach-current-pairing.json').read_text())


def request(path, headers=None, method='GET', data=None):
    req = urllib.request.Request('http://127.0.0.1:' + str(pair['port']) + path,
                                 headers=headers or {}, method=method, data=data)
    try:
        with HTTP.open(req, timeout=5) as response:
            return response.status, json.load(response)
    except urllib.error.HTTPError as error:
        return error.code, None


def counts(path, immutable=False):
    # A sqlite3.backup snapshot is self-contained, but inherits WAL journal mode.
    # immutable avoids opening sidecars for the private static backup only.
    uri = path.as_uri() + '?mode=ro' + ('&immutable=1' if immutable else '')
    db = sqlite3.connect(uri, uri=True)
    try:
        result = {}
        for table in ['browser_notification_grants', 'delivery_receipts', 'app_delivery_receipts']:
            exists = db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone()
            result[table] = db.execute('SELECT count(*) FROM ' + table).fetchone()[0] if exists else 0
        return result
    finally:
        db.close()


before = counts(ROOT / 'backup/coach-delivery-receipts.sqlite', immutable=True)
auth = {'Authorization': 'Bearer ' + pair['token']}
status, scope = request('/browser-notification/workspaces', auth)
assert status == 200, status
noauth, _ = request('/browser-notification/workspaces')
assert noauth == 401, noauth
wrong, _ = request('/browser-notification/workspaces', {**auth, 'Origin': 'https://attacker.invalid'})
assert wrong == 403, wrong
# Reject at the Origin gate before the body handler; never submits a valid grant.
write, _ = request('/browser-notification/grant', {**auth, 'Content-Type': 'application/json'}, 'POST', b'{}')
assert write == 403, write
with HTTP.open('http://127.0.0.1:7676/healthz', timeout=5) as response:
    health = json.load(response)
# The public edge rejects Python's default urllib client (403); use the same
# curl/no-proxy health probe prescribed by the workspace's runbook.
public_health = json.loads(subprocess.check_output([
    'curl', '--noproxy', '*', '-fsS', '--max-time', '15',
    'https://mcp.workspaceport.com/healthz'], text=True))
assert public_health['ok'] and public_health['bootId'] == health['bootId']
after = counts(STATE / 'coach-delivery-receipts.sqlite')
assert before == after, (before, after)
result = {'status': 'PASS', 'healthOk': health['ok'], 'publicHealthOk': public_health['ok'],
          'bootId': health['bootId'], 'tools': health['tools'], 'productionPort': pair['port'],
          'scopeGETBearerNoOrigin': status, 'scopeGETNoAuth': noauth, 'scopeGETWrongOrigin': wrong,
          'grantPOSTNoOrigin': write, 'authorizedWorkspaceCount': len(scope['workspaceIds']),
          'grantCountReturned': len(scope['grants']), 'receiptTableCountsBefore': before,
          'receiptTableCountsAfter': after, 'noGrantOrReceiptRowsAdded': True}
(ROOT / 'production-readonly-smoke.json').write_text(json.dumps(result, indent=2) + '\n')
print(json.dumps(result, indent=2))
