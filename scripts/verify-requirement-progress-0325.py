"""Production GET/security probes only; never create requirements or credentials."""
import hashlib
import json
from pathlib import Path
import sqlite3
import subprocess
import urllib.request
import urllib.error

STATE = Path('/Users/liz/.local/share/devspace')
EVIDENCE = Path('/Users/liz/agy/evidence/DEVSPACE_EXTENSION_0325_20261114')
PROD = Path('/Users/liz/agy/devspace')
HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}))
deployment = json.loads((EVIDENCE / 'deployment.json').read_text())
assert deployment['status'] == 'DEPLOYED_BROWSER_RELOAD_PENDING'
pair = json.loads((STATE / 'coach-current-pairing.json').read_text())
base = 'http://127.0.0.1:' + str(pair['port'])
headers = {'Authorization': 'Bearer ' + pair['token']}


def request(url, expected=200, extra=None, method='GET'):
    try:
        response = HTTP.open(urllib.request.Request(url, headers=extra or {}, method=method), timeout=10)
    except urllib.error.HTTPError as error:
        response = error
    with response:
        assert response.code == expected, (url.split('?')[0], response.code, expected)
        raw = response.read()
        return json.loads(raw), response.headers


def snapshot():
    result = {}
    for name in ['coach-review-events.sqlite', 'coach-delivery-receipts.sqlite']:
        with sqlite3.connect((STATE / name).as_uri() + '?mode=ro', uri=True) as db:
            db.execute('PRAGMA query_only=ON')
            db.execute('BEGIN')
            tables = {}
            for (table,) in db.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"):
                rows = sorted(json.dumps(row, separators=(',', ':'), default=str)
                              for row in db.execute('SELECT * FROM "' + table + '"'))
                tables[table] = {'count': len(rows), 'sha256': hashlib.sha256('\n'.join(rows).encode()).hexdigest()}
            result[name] = tables
    return result


before = snapshot()
assert before == deployment['dataAfter']
health, _ = request('http://127.0.0.1:7676/healthz')
assert health['tools'] == 112 and health['schemaRevision'].startswith('user-requirement-progress-v1+')
public = json.loads(subprocess.check_output(['curl', '--fail', '--silent', '--show-error', '--noproxy', '*',
                                           'https://mcp.workspaceport.com/healthz'], text=True))
assert public['bootId'] == health['bootId'] and public['schemaFingerprint'] == health['schemaFingerprint']
scope, _ = request(base + '/browser-notification/workspaces', extra=headers)
assert set(scope['workspaceIds']) == {'ws_9adc027a-b6e2-4003-8e5c-31c1e8840ed4', 'ws_cd623960-4ee6-4a31-a74a-28a7ea025527'}
counts = {}
for workspace in scope['workspaceIds']:
    url = base + '/requirement-progress?workspaceId=' + workspace
    page, response_headers = request(url, extra=headers)
    assert page['schema'] == 'DEVSPACE_REQUIREMENT_PROGRESS_V1' and page['readOnly'] is True
    assert page['rows'] == [] and page['total'] == 0 and page['nextOffset'] is None
    assert response_headers['cache-control'] == 'no-store'
    request(url, expected=401)
    request(url, expected=403, extra={**headers, 'Origin': 'https://evil.invalid'})
    request(url, expected=403, extra={**headers, 'Host': 'evil.invalid'})
    request(url, expected=405, extra=headers, method='POST')
    for query in ['&limit=51', '&offset=-1', '&archive=true', '&workspaceId=' + workspace]:
        request(url + query, expected=400, extra=headers)
    backlog, _ = request(base + '/notification-backlog?workspaceId=' + workspace, extra=headers)
    counts[workspace] = backlog['total']
request(base + '/requirement-progress', expected=400, extra=headers)
request(base + '/requirement-progress?workspaceId=ws_unapproved_probe', expected=403, extra=headers)
assert sorted(counts.values()) == [1, 17]
after = snapshot()
assert before == after, 'Read-only/security probes changed durable data'
for name, entry in deployment['files'].items():
    assert hashlib.sha256((PROD / name).read_bytes()).hexdigest() == entry['after'], name
report = {'status': 'PASS', 'version': '0.3.25', 'bootId': health['bootId'], 'tools': health['tools'],
          'publicHealthMatches': True, 'schemaFingerprint': health['schemaFingerprint'],
          'authorizedScopesUnchanged': True, 'requirementListsEmpty': True, 'backlogCounts': counts,
          'authOriginHostScopeQueryPostChecks': 'PASS', 'durableRowsUnchangedByProbes': True,
          'deployedBytesMatch': True, 'productionBrowserAcceptance': 'PENDING_USER_RELOAD',
          'realRequirementLifecycle': 'NOT_RUN', 'authenticatedMcpToolsList': 'NOT_RUN_NO_NEW_CREDENTIAL_ISSUED'}
(EVIDENCE / 'production-verification.json').write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps(report, indent=2))
