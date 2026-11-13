"""Real production GET/security probes; no valid mutation or browser commands."""
import hashlib
import json
from pathlib import Path
import sqlite3
import subprocess
import urllib.error
import urllib.parse
import urllib.request

STATE = Path('/Users/liz/.local/share/devspace')
EVIDENCE = Path('/Users/liz/agy/evidence/DEVSPACE_EXTENSION_0324_20261113')
HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}))
pair = json.loads((STATE / 'coach-current-pairing.json').read_text())
auth = {'Authorization': 'Bearer ' + pair['token']}


def fingerprint(name):
    with sqlite3.connect((STATE / name).as_uri() + '?mode=ro', uri=True) as db:
        db.execute('PRAGMA query_only=ON')
        db.execute('BEGIN')
        result = {}
        for (table,) in db.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"):
            encoded = sorted(json.dumps(row, separators=(',', ':'), default=str)
                             for row in db.execute('SELECT * FROM "' + table + '"').fetchall())
            result[table] = {'count': len(encoded), 'sha256': hashlib.sha256('\n'.join(encoded).encode()).hexdigest()}
        return result


def request(path, headers=auth, method='GET'):
    req = urllib.request.Request('http://127.0.0.1:' + str(pair['port']) + path,
                                 headers=headers, method=method, data=b'{}' if method == 'POST' else None)
    try:
        with HTTP.open(req, timeout=5) as response:
            return response.status, dict(response.headers), json.load(response)
    except urllib.error.HTTPError as error:
        return error.code, {}, None


assert EVIDENCE.is_dir(), 'Run only after authorized 0.3.24 deployment'
deployment = json.loads((EVIDENCE / 'deployment.json').read_text())
assert deployment['status'] == 'DEPLOYED_BROWSER_RELOAD_PENDING', 'Inspect incomplete deployment before probing'
databases = ['coach-review-events.sqlite', 'coach-delivery-receipts.sqlite']
before = {name: fingerprint(name) for name in databases}
code, _, scope = request('/browser-notification/workspaces')
assert code == 200 and scope['workspaceIds']
selected = scope['workspaceIds'][0]
url = '/notification-backlog?workspaceId=' + urllib.parse.quote(selected, safe='')
statuses = {}
statuses['missingAuth'] = request(url, {})[0]
statuses['wrongOrigin'] = request(url, {**auth, 'Origin': 'https://attacker.invalid'})[0]
statuses['outsideScope'] = request('/notification-backlog?workspaceId=ws_BACKLOG_PROBE_OUTSIDE_AUTHORIZED_SCOPE')[0]
statuses['missingWorkspace'] = request('/notification-backlog')[0]
statuses['duplicateSelector'] = request(url + '&workspaceId=' + urllib.parse.quote(selected, safe=''))[0]
statuses['excessiveLimit'] = request(url + '&limit=51')[0]
statuses['archiveQueryDenied'] = request(url + '&archive=true')[0]
statuses['postDenied'] = request(url, {**auth, 'Origin': 'chrome-extension://bapcebjlgncogfpgbhllioaichcldkbl', 'Content-Type': 'application/json'}, 'POST')[0]
assert statuses == {'missingAuth': 401, 'wrongOrigin': 403, 'outsideScope': 403,
                    'missingWorkspace': 400, 'duplicateSelector': 400, 'excessiveLimit': 400,
                    'archiveQueryDenied': 400, 'postDenied': 405}, statuses
inventories = []
for workspace_id in scope['workspaceIds']:
    offset = 0
    rows = []
    seen = set()
    for _ in range(100):
        code, headers, page = request('/notification-backlog?' + urllib.parse.urlencode(
            {'workspaceId': workspace_id, 'limit': 50, 'offset': offset}))
        assert code == 200, (code, workspace_id)
        assert headers.get('cache-control') == 'no-store'
        assert page['schema'] == 'DEVSPACE_NOTIFICATION_BACKLOG_V1' and page['readOnly'] is True
        assert page['workspaceId'] == workspace_id and page['offset'] == offset and page['limit'] == 50
        assert len(page['rows']) == min(50, max(0, page['total'] - offset))
        for row in page['rows']:
            identity = (row['source'], row['workspaceId'], row['operationId'], row['eventId'])
            assert identity not in seen, 'Duplicate page identity'
            seen.add(identity)
            assert row['deliveryWorkspaceId'] == workspace_id
            assert not {'packetJson', 'nonce', 'token', 'guardian_pid', 'thread_id'}.intersection(row)
        rows.extend(page['rows'])
        if page['nextOffset'] is None:
            break
        assert page['nextOffset'] == offset + len(page['rows']) and page['nextOffset'] > offset
        offset = page['nextOffset']
    else:
        raise RuntimeError('Bounded page budget exceeded; no replay or mutation attempted')
    assert len(rows) == page['total']
    smoke = next((row for row in rows if row['eventId'] == '258'), None)
    if smoke:
        assert smoke['testOnly'] is True and smoke['executionState'] == 'NOT_EXECUTED'
        assert smoke['domReceiptAt'] and smoke['reviewDecision'] is None
    inventories.append({'workspaceId': workspace_id, 'total': page['total'], 'rowsRead': len(rows),
                        'hasSmoke258': bool(smoke), 'noBodyOrCredentialExport': True})
with HTTP.open('http://127.0.0.1:7676/healthz', timeout=5) as response:
    health = json.load(response)
public = json.loads(subprocess.check_output(['curl', '--noproxy', '*', '-fsS', '--max-time', '15',
    'https://mcp.workspaceport.com/healthz'], text=True))
assert health['ok'] and public['ok'] and health['bootId'] == public['bootId'] == deployment['healthAfter']['bootId']
after = {name: fingerprint(name) for name in databases}
assert before == after, 'Live stores changed during probes; inspect, never restore old state'
report = {'status': 'PASS', 'version': '0.3.24', 'bootId': health['bootId'], 'tools': health['tools'],
          'localAndPublicHealth': True, 'authenticatedNoOriginGET': 200, 'securityStatuses': statuses,
          'inventories': inventories, 'scopeCount': len(scope['workspaceIds']), 'grantCount': len(scope['grants']),
          'allEventRunReviewEvidenceReceiptGrantDataUnchanged': True,
          'before': before, 'after': after, 'browserReloadVerified': False}
output = EVIDENCE / 'production-readonly-check.json'
assert not output.exists(), 'Prior probe evidence exists; inspect before rerun'
output.write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps({k: v for k, v in report.items() if k not in ['before', 'after']}, indent=2))
