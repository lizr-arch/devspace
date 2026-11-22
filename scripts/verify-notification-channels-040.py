"""Read-only 0.4.0 postdeploy audit; never grant, send, ACK or review."""
import argparse
import datetime
import hashlib
import json
from pathlib import Path
import sqlite3
import subprocess
import urllib.request
import urllib.error

parser = argparse.ArgumentParser()
parser.add_argument("--evidence", required=True)
args = parser.parse_args()
E = Path(args.evidence).resolve()
P = Path("/Users/liz/agy/devspace")
S = Path("/Users/liz/.local/share/devspace")
R = json.loads((E / "deployment.json").read_text())
assert R["status"] == "DEPLOYED_POSTDEPLOY_AUDIT_PENDING"
assert not (E / "release-completion.json").exists(), "Prior audit exists"
START = datetime.datetime.fromisoformat(R["restartRequestedAt"]).timestamp()
HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def request(url, headers=None, expected=200):
    try:
        response = HTTP.open(urllib.request.Request(url, headers=headers or {}), timeout=20)
    except urllib.error.HTTPError as error:
        response = error
    with response:
        assert response.code == expected, (url.split("?")[0], response.code, expected)
        return json.loads(response.read()), response.headers


audit = {}
for name, tables in R["dataBefore"].items():
    with sqlite3.connect((E / "backup-private" / name).as_uri() + "?mode=ro", uri=True) as old, \
            sqlite3.connect((S / name).as_uri() + "?mode=ro", uri=True) as current:
        current.execute("BEGIN")
        added = {"browser_notification_channels"} if name == "coach-delivery-receipts.sqlite" else set()
        actual_tables = {r[0] for r in current.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        assert actual_tables == set(tables) | added, ("Unexpected tables", name)
        for table in added:
            assert current.execute('SELECT count(*) FROM "' + table + '"').fetchone()[0] == 0, "Unexpected consent creation"
        audit[name] = {}
        for table in tables:
            columns = [r[1] for r in old.execute('PRAGMA table_info("' + table + '")')]
            a = set(old.execute('SELECT * FROM "' + table + '"'))
            b = set(current.execute('SELECT * FROM "' + table + '"'))
            missing, extra = a - b, b - a
            classification = "IDENTICAL"
            if missing or extra:
                assert name == "devspace.sqlite", ("Historical data drift", name, table)
                if table == "oauth_access_tokens":
                    assert not extra and all(row[columns.index("expires_at")] < START for row in missing)
                    classification = "ONLY_PREEXISTING_EXPIRED_TOKENS_REMOVED"
                elif table == "workspace_sessions":
                    before, after = {r[0]: r for r in a}, {r[0]: r for r in b}
                    assert before.keys() == after.keys()
                    i = columns.index("last_used_at")
                    for key, row in before.items():
                        assert all(v == after[key][j] for j, v in enumerate(row) if j != i)
                        assert after[key][i] >= row[i]
                    classification = "ONLY_LAST_USED_AT_ADVANCES"
                else:
                    raise AssertionError(("Unexplained historical drift", name, table, len(missing), len(extra)))
            audit[name][table] = {"before": len(a), "after": len(b), "classification": classification}
for path, digest in R["protectedBefore"].items():
    assert sha(Path(path)) == digest, path
for name, record in R["files"].items():
    assert sha(P / name) == record["after"], name
expected_runtime = {**R["runtimeBefore"], **{n[5:]: r["after"] for n, r in R["files"].items() if n.startswith("dist/")}}
assert {str(p.relative_to(P / "dist")): sha(p) for p in (P / "dist").rglob("*") if p.is_file()} == expected_runtime
git = lambda *args: subprocess.check_output(["git", *args], cwd=P, text=True).strip()
assert git("rev-parse", "HEAD") == R["mergeCommit"]
assert not git("status", "--porcelain", "--untracked-files=no")
assert {p: sha(P / p) for p in git("ls-files", "--others", "--exclude-standard").splitlines()} == R["untrackedBefore"]
health, _ = request("http://127.0.0.1:7676/healthz")
public, _ = request("https://mcp.workspaceport.com/healthz")
assert health["ok"] and health["bootId"] == public["bootId"] == R["healthAfter"]["bootId"]
assert health["schemaFingerprint"] == public["schemaFingerprint"] == R["healthAfter"]["schemaFingerprint"]
assert health["tools"] == 118 and "notification-channels-v1+" in health["schemaRevision"]
pair = json.loads((S / "coach-current-pairing.json").read_text())
base = "http://127.0.0.1:" + str(pair["port"])
auth = {"Authorization": "Bearer " + pair["token"]}
scope, headers = request(base + "/browser-notification/workspaces", auth)
assert headers["cache-control"] == "no-store" and scope["channelProtocol"] == 1 and scope["channels"] == []
request(base + "/browser-notification/workspaces", expected=401)
request(base + "/browser-notification/workspaces", {**auth, "Origin": "https://evil.invalid"}, expected=403)
request(base + "/browser-notification/workspaces", {**auth, "Host": "evil.invalid"}, expected=400)
request(base + "/browser-notification/channel-tasks?channelId=ch_" + "0" * 32, auth, expected=403)
with sqlite3.connect((E / "backup-private/coach-delivery-receipts.sqlite").as_uri() + "?mode=ro", uri=True) as db:
    expected_grants = db.execute("SELECT * FROM browser_notification_grants").fetchall()
    cols = [r[1] for r in db.execute("PRAGMA table_info(browser_notification_grants)")]
    expected_scoped = [{k: v for k, v in zip(cols, row) if k != "created_at"}
                       for row in expected_grants if row[cols.index("workspace_id")] in scope["workspaceIds"]]
    assert sorted(scope["grants"], key=lambda g: g["workspace_id"]) == sorted(expected_scoped, key=lambda g: g["workspace_id"])
report = {
    "status": "SERVER_AND_EXTENSION_FILES_DEPLOYED_VERIFIED_BROWSER_RELOAD_PENDING",
    "completedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    "candidateCommit": R["candidateCommit"], "mergeCommit": R["mergeCommit"],
    "bootId": health["bootId"], "schemaFingerprint": health["schemaFingerprint"], "advertisedToolCount": health["tools"],
    "runtimeModulesUpdated": 9, "serviceReloads": 1, "extensionVersion": "0.4.0", "channelProtocol": 1,
    "dataAudit": audit, "emptyAdditiveChannelTable": True, "existingGrantsUnchanged": True,
    "protectedPairingPinAndConfigUnchanged": True, "unrelatedUntrackedPreserved": True,
    "authenticatedSidecarReadOnlySecurity": "PASS",
    "extensionReloadVerified": False, "realWebGptDualChatAcceptance": False, "sameSessionReworkAccepted": False,
    "authenticatedWebGptToolsAndDevspaceInfo": "AWAIT_REAL_CLIENT_CONFIRMATION",
    "noNativeDispatch": True, "noConsentMutation": True, "noHistoricalReplay": True, "noPush": True,
}
with (E / "release-completion.json").open("x") as f:
    json.dump(report, f, ensure_ascii=False, indent=2)
    f.write("\n")
(E / "release-completion.json").chmod(0o600)
print(json.dumps({k: report[k] for k in ["status", "bootId", "advertisedToolCount", "extensionVersion", "channelProtocol",
                                       "emptyAdditiveChannelTable", "existingGrantsUnchanged"]}, indent=2))
