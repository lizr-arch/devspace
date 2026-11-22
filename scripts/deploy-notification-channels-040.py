"""Pinned one-shot 0.4.0 release. Never interrupt active work or replay sends."""
import argparse
import datetime
import hashlib
import json
import os
from pathlib import Path
import plistlib
import shutil
import sqlite3
import subprocess
import time
import urllib.request
import urllib.error

SOURCE = Path(__file__).resolve().parents[1]
PROD = Path("/Users/liz/agy/devspace")
STATE = Path("/Users/liz/.local/share/devspace")
PLIST = Path.home() / "Library/LaunchAgents/com.liz.devspace.plist"
BASE = "9d16aa1d14f73b005fc6dfc532bda87588b4f569"
MODULES = {
    "coach-channel-tasks.js", "coach-delivery-route.js", "coach-notification-channels.js",
    "coach-review-events.js", "managed-coach-sidecar.js", "server/server-helpers.js",
    "server/server-types.js", "server/tools-info.js", "server/tools-opencode-session.js",
}
DBS = ["devspace.sqlite", "coach-review-events.sqlite", "coach-delivery-receipts.sqlite",
       "coach-realtime.sqlite", "native-agent-observer.sqlite"]
HISTORICAL = {
    "webgpt-devspace-7676-deploy-f4e4-20261112-v1",
    "webgpt-devspace-7676-deploy-f4e4-corrected-20261112-v2",
    "webgpt-dispatch-devspace-mcp-events-p0-001-20261112",
}
HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def git(root, *args):
    return subprocess.check_output(["git", *args], cwd=root, text=True).strip()


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def inventory(root):
    return {str(p.relative_to(root)): sha(p) for p in root.rglob("*") if p.is_file()}


def untracked():
    return {p: sha(PROD / p) for p in git(PROD, "ls-files", "--others", "--exclude-standard").splitlines()}


def get(path, headers=None):
    url = path if path.startswith("https://") else "http://127.0.0.1:7676" + path
    return json.load(HTTP.open(urllib.request.Request(url, headers=headers or {}), timeout=20))


def fingerprint(path):
    with sqlite3.connect(path.as_uri() + "?mode=ro", uri=True) as db:
        db.execute("BEGIN")
        result = {}
        for (table,) in db.execute("SELECT name FROM sqlite_master WHERE type='table'"):
            rows = sorted(json.dumps(row, separators=(",", ":"), default=str)
                          for row in db.execute('SELECT * FROM "' + table + '"'))
            result[table] = {"count": len(rows), "sha256": hashlib.sha256("\n".join(rows).encode()).hexdigest()}
        return result


def unsettled():
    with sqlite3.connect((STATE / "devspace.sqlite").as_uri() + "?mode=ro", uri=True) as db:
        rows = db.execute("SELECT id,tool_name,result_json,side_effect_applied FROM operations "
                          "WHERE tool_name LIKE 'opencode%' AND status='running' ORDER BY id").fetchall()
        assert {r[0] for r in rows} == HISTORICAL and all(
            r[1] == "opencode_test_session_send" and r[2] is None and r[3] == 0 for r in rows), "New unsettled native work"
        return rows


def idle():
    m = get("/monitor/api")
    with sqlite3.connect((STATE / "coach-review-events.sqlite").as_uri() + "?mode=ro", uri=True) as db:
        active = db.execute("SELECT workspace_id,operation_id,started_at FROM coach_agent_runs WHERE state='RUNNING'").fetchall()
        native = db.execute("SELECT workspace_id,operation_id,state FROM coach_opencode_task_runs "
                            "WHERE state IN ('RUNNING','ACCEPTED','UNCERTAIN','CREATING')").fetchall()
    children = [int(line.split()[0]) for line in subprocess.check_output(
        ["ps", "-axo", "pid=,ppid="], text=True).splitlines() if int(line.split()[1]) == m["process"]["pid"]]
    summary = {"bootId": m["service"]["bootId"], "pid": m["process"]["pid"],
               "jobs": m["jobs"]["active"], "httpInFlight": m["requests"]["http"]["inFlight"],
               "mcpInFlight": m["requests"]["mcp"]["inFlight"], "activeAgentRuns": active,
               "activeNativeTasks": native, "serviceChildren": children}
    if active or native or children or summary["jobs"] or summary["httpInFlight"] or summary["mcpInFlight"]:
        raise RuntimeError("BLOCKED_ACTIVE_WORK_NO_CHANGES: " + json.dumps(summary))
    assert subprocess.run(["pgrep", "-f", "dist/codex-worker"], capture_output=True).returncode == 1, "Active separate worker"
    unsettled()
    return summary


def protected():
    paths = [STATE / "coach-pairing-token", STATE / "coach-current-pairing.json", PLIST]
    for name in ["coach-routes", "coach-app-turns", "coach-app-thread-bindings", "coach-app-thread-owners", "native-outbound"]:
        paths.extend(p for p in (STATE / name).rglob("*") if p.is_file() and not p.name.endswith(("-wal", "-shm", "-journal")))
    return {str(p): sha(p) for p in paths if p.exists()}


parser = argparse.ArgumentParser()
parser.add_argument("--expected-release", required=True)
parser.add_argument("--evidence", required=True)
parser.add_argument("--apply", action="store_true")
args = parser.parse_args()
E = Path(args.evidence).resolve()
assert len(args.expected_release) == 40 and all(c in "0123456789abcdef" for c in args.expected_release)
assert git(SOURCE, "rev-parse", "HEAD") == args.expected_release
assert not git(SOURCE, "status", "--porcelain", "--untracked-files=no"), "Candidate tracked WIP"
assert git(PROD, "rev-parse", "HEAD") == BASE and git(PROD, "branch", "--show-current") == "main"
assert not git(PROD, "status", "--porcelain", "--untracked-files=no"), "Production tracked WIP"
assert not (E / "deployment.json").exists(), "Prior attempt exists: inspect receipt; never replay deployment"
checks = json.loads((E / "release-checks.json").read_text())
assert checks["candidateCommit"] == args.expected_release and all(r["exitCode"] == 0 for r in checks["checks"])
assert len(checks["checks"]) >= 14, "Release checks missing"
for key in ["dependencies", "devDependencies"]:
    assert json.loads((SOURCE / "package.json").read_text())[key] == json.loads((PROD / "package.json").read_text())[key]
assert not git(SOURCE, "diff", BASE, "HEAD", "--", "package-lock.json")
assert json.loads((SOURCE / "coach-browser-extension/manifest.json").read_text())["version"] == "0.4.0"
changed = {str(p.relative_to(SOURCE / "dist")) for p in (SOURCE / "dist").rglob("*.js")
           if not (PROD / "dist" / p.relative_to(SOURCE / "dist")).exists()
           or sha(p) != sha(PROD / "dist" / p.relative_to(SOURCE / "dist"))}
assert changed == MODULES, ("Unexpected runtime delta", sorted(changed))
prior = json.loads(Path("/Users/liz/agy/evidence/DEVSPACE_OPENCODE_MANAGED_RELEASE_20261116/deployment.json").read_text())
for name, record in prior["files"].items():
    assert sha(PROD / name) == record["after"], "Production release drift: " + name
config = plistlib.loads(PLIST.read_bytes())
assert config["WorkingDirectory"] == str(PROD) and config["KeepAlive"] is True
assert config.get("EnvironmentVariables", {}).get("DEVSPACE_OPENCODE_TASK_SESSIONS") == "true"
preflight = idle()
health_before = get("/healthz")
data_before = {name: fingerprint(STATE / name) for name in DBS}
assert "browser_notification_channels" not in data_before["coach-delivery-receipts.sqlite"], "Unexpected existing channel data"
runtime_before, untracked_before, protected_before = inventory(PROD / "dist"), untracked(), protected()
source_files = git(SOURCE, "diff", "--name-only", BASE, "HEAD").splitlines()
if not args.apply:
    print(json.dumps({"status": "PREFLIGHT_PASS_NO_MUTATIONS", "releaseCommit": args.expected_release,
                      "runtimeModules": len(MODULES), "preflight": preflight}, indent=2))
    raise SystemExit(0)

report = {"status": "BACKUP_PREPARING", "candidateCommit": args.expected_release, "mainBefore": BASE,
          "scriptSha256": sha(Path(__file__)), "preflight": preflight, "dataBefore": data_before,
          "runtimeBefore": runtime_before, "untrackedBefore": untracked_before, "protectedBefore": protected_before,
          "files": {}, "noDispatch": True, "noConsentMutation": True, "noPush": True}
with (E / "deployment.json").open("x") as f:
    json.dump(report, f, indent=2)
(E / "deployment.json").chmod(0o600)


def save():
    (E / "deployment.json").write_text(json.dumps(report, indent=2) + "\n")


try:
    for name in source_files + ["dist/" + module for module in sorted(MODULES)]:
        source, target = SOURCE / name, PROD / name
        assert source.is_file() and not source.is_symlink() and not target.is_symlink()
        if target.exists():
            dest = E / "backup" / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(target, dest)
        dest = E / "release" / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, dest)
        report["files"][name] = {"before": sha(target) if target.exists() else None, "after": sha(source)}
    private = E / "backup-private"
    private.mkdir(mode=0o700)
    for i, path in enumerate(protected_before):
        shutil.copy2(path, private / str(i))
        (private / str(i)).chmod(0o600)
    for name in DBS:
        with sqlite3.connect((STATE / name).as_uri() + "?mode=ro", uri=True) as db:
            snapshot = sqlite3.connect(private / name)
            try:
                db.backup(snapshot)
                assert snapshot.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
            finally:
                snapshot.close()
        (private / name).chmod(0o600)
        assert fingerprint(private / name) == data_before[name], "Concurrent change during backup: " + name
    report["status"] = "BACKUP_COMPLETE_MERGE_PENDING"
    save()
    idle()
    assert {name: fingerprint(STATE / name) for name in DBS} == data_before
    assert inventory(PROD / "dist") == runtime_before and untracked() == untracked_before and protected() == protected_before
    subprocess.run(["git", "merge", "--no-ff", args.expected_release, "-m", "Merge independent notification channels and extension 0.4.0"], cwd=PROD, check=True)
    report.update(mergeCommit=git(PROD, "rev-parse", "HEAD"), status="MERGED_RUNTIME_PENDING")
    save()
    idle()
    for name, record in report["files"].items():
        target = PROD / name
        if name.startswith("dist/"):
            assert (sha(target) if target.exists() else None) == record["before"]
            temp = target.with_name(target.name + ".channels040-new")
            assert not temp.exists()
            shutil.copy2(E / "release" / name, temp)
            os.replace(temp, target)
        else:
            assert sha(target) == record["after"]
    report["status"] = "FILES_READY_RESTART_PENDING"
    save()
    now = idle()
    assert protected() == protected_before and untracked() == untracked_before
    assert {name: fingerprint(STATE / name) for name in DBS} == data_before
    report["restartRequestedAt"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
    save()
    # Existing KeepAlive service; no environment change or bootout/bootstrap needed.
    subprocess.run(["launchctl", "kill", "SIGTERM", f"gui/{os.getuid()}/com.liz.devspace"], check=True)
    for _ in range(120):
        try:
            health = get("/healthz")
            if health["ok"] and health["bootId"] != now["bootId"]:
                break
        except (OSError, ValueError):
            pass
        time.sleep(.5)
    else:
        raise RuntimeError("No healthy new boot. Inspect receipt before further service action.")
    assert health["tools"] == health_before["tools"] + 1 and "notification-channels-v1+" in health["schemaRevision"]
    assert protected() == protected_before and untracked() == untracked_before
    expected = {**runtime_before, **{m: report["files"]["dist/" + m]["after"] for m in MODULES}}
    assert inventory(PROD / "dist") == expected
    assert not git(PROD, "status", "--porcelain", "--untracked-files=no")
    assert unsettled()
    public = get("https://mcp.workspaceport.com/healthz")
    assert public["bootId"] == health["bootId"] and public["schemaFingerprint"] == health["schemaFingerprint"]
    report.update(status="DEPLOYED_POSTDEPLOY_AUDIT_PENDING",
                  healthAfter={k: health[k] for k in ["ok", "bootId", "tools", "schemaRevision", "schemaFingerprint"]},
                  serviceReloads=1, extensionReloadVerified=False, realWebGptAck=False)
except Exception as error:
    report.update(status="INCOMPLETE_INSPECT_BEFORE_RETRY", error=str(error))
    raise
finally:
    save()
print(json.dumps({k: report[k] for k in ["status", "candidateCommit", "mergeCommit", "healthAfter"]}, indent=2))
