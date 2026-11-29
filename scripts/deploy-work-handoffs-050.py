"""Pinned 0.5.0 deploy: preserve data/consent, no native prompt or fabricated ACK."""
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

C = Path(__file__).resolve().parents[1]
P = Path("/Users/liz/agy/devspace")
S = Path.home() / ".local/share/devspace"
BASE = "7cc56f0aa2887f71fb99055ff3d05c23ee3fd82f"
ADDED_TOOLS = 2
MODULES = {"coach-work-handoffs.js", "coach-channel-tasks.js", "coach-delivery-route.js",
           "coach-review-events.js", "managed-coach-sidecar.js", "opencode-session-adapter.js",
           "server/server-helpers.js", "server/server-types.js", "server/tools-info.js",
           "server/tools-opencode-session.js"}
DBS = ["devspace.sqlite", "coach-review-events.sqlite", "coach-delivery-receipts.sqlite",
       "coach-realtime.sqlite", "native-agent-observer.sqlite"]
OLD = {"TR-EXPERT-AB-001-A-send-20261123-v1", "TR-EXPERT-AB-001-B-send-20261123-v1"}
HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def sha(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()


def git(root, *args):
    return subprocess.check_output(["git", *args], cwd=root, text=True).strip()


def inventory(root):
    return {str(p.relative_to(root)): sha(p) for p in root.rglob("*") if p.is_file()}


def get(url):
    return json.load(HTTP.open(urllib.request.Request(url, headers={
        "User-Agent": "Mozilla/5.0 DevSpace-Release-Verification/work-handoff"}), timeout=20))


def local(path):
    return get("http://127.0.0.1:7676" + path)


def ro(path):
    return sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)


def idle():
    m = local("/monitor/api")
    assert m["jobs"]["active"] == m["requests"]["http"]["inFlight"] == m["requests"]["mcp"]["inFlight"] == 0, "Service busy"
    with ro(S / "coach-review-events.sqlite") as db:
        assert db.execute("SELECT count(*) FROM coach_agent_runs WHERE state='RUNNING'").fetchone()[0] == 0
        assert db.execute("SELECT count(*) FROM coach_opencode_task_runs WHERE state IN ('RUNNING','ACCEPTED','CREATING')").fetchone()[0] == 0
        rows = db.execute("SELECT operation_id,binding_json FROM coach_opencode_task_runs WHERE state='UNCERTAIN'").fetchall()
    for operation, raw in rows:
        b = json.loads(raw)
        assert operation in OLD, "Unknown uncertain task"
        result = json.loads(subprocess.check_output(["opencode", "api", "get", "/api/session/" + b["sessionId"],
            "--header", "x-opencode-directory: " + b["directory"]], text=True, timeout=30))
        native = result.get("data", result)
        assert native["id"] == b["sessionId"] and native.get("outcome") == "succeeded"
    processes = subprocess.check_output(["ps", "-axo", "pid=,ppid="], text=True).splitlines()
    assert not any(int(row.split()[1]) == m["process"]["pid"] for row in processes), "Service has child work"
    assert subprocess.run(["pgrep", "-f", "dist/codex-worker"], capture_output=True).returncode == 1
    return {"bootId": m["service"]["bootId"], "pid": m["process"]["pid"]}


def audit(evidence, started):
    result = {}
    for name in DBS:
        with ro(evidence / "backup-private" / name) as a, ro(S / name) as b:
            b.execute("BEGIN")
            before = {r[0] for r in a.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            after = {r[0] for r in b.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            added = {"coach_work_handoffs", "coach_work_owners"} if name == "coach-delivery-receipts.sqlite" else set()
            assert after == before | added, ("Schema drift", name)
            result[name] = {}
            for table in before:
                columns = [r[1] for r in a.execute('PRAGMA table_info("' + table + '")')]
                assert columns == [r[1] for r in b.execute('PRAGMA table_info("' + table + '")')]
                aa, bb = set(a.execute('SELECT * FROM "' + table + '"')), set(b.execute('SELECT * FROM "' + table + '"'))
                classification = "IDENTICAL"
                if aa != bb:
                    allowed = {"workspace_sessions": {"last_used_at"}, "coach_opencode_task_runs": {"observed_at"},
                               "coach_opencode_settlement_diagnostics": {"last_observed_at"}}.get(table)
                    if allowed:
                        keys = 1 if table == "workspace_sessions" else 2
                        old, new = {r[:keys]: r for r in aa}, {r[:keys]: r for r in bb}
                        assert old.keys() == new.keys()
                        for k, row in old.items():
                            for i, v in enumerate(row):
                                assert new[k][i] >= v if columns[i] in allowed else new[k][i] == v
                        classification = "ONLY_ACTIVITY_TIMESTAMP_ADVANCED"
                    elif table in {"oauth_access_tokens", "oauth_refresh_tokens"}:
                        assert bb <= aa and all(r[columns.index("expires_at")] < started for r in aa - bb)
                        classification = "ONLY_EXPIRED_TOKENS_REMOVED"
                    elif name == "devspace.sqlite" and table in {"operations", "project_memory_access_events"}:
                        assert aa <= bb
                        classification = "CONCURRENT_CLIENT_APPEND_ONLY"
                    else:
                        raise AssertionError(("Historical data changed", name, table))
                result[name][table] = {"before": len(aa), "after": len(bb), "classification": classification}
            for table in added:
                assert b.execute('SELECT count(*) FROM "' + table + '"').fetchone()[0] == 0, "No takeover authorized during deploy"
    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--release", required=True)
    parser.add_argument("--evidence", required=True)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    e = Path(args.evidence).resolve()
    assert not (e / "deployment.json").exists(), "Prior attempt: inspect receipt, never blindly replay"
    assert git(C, "rev-parse", "HEAD") == args.release and git(P, "rev-parse", "HEAD") == BASE
    assert git(P, "branch", "--show-current") == "main"
    assert not git(C, "status", "--porcelain", "--untracked-files=no")
    assert not git(P, "status", "--porcelain", "--untracked-files=no")
    checks = json.loads((e / "release-checks.json").read_text())
    assert checks["candidateCommit"] == args.release and len(checks["checks"]) >= 14
    assert all(r["exitCode"] == 0 for r in checks["checks"])
    before, after = inventory(P / "dist"), inventory(C / "dist")
    delta = {k for k in before.keys() | after.keys() if before.get(k) != after.get(k)}
    assert delta - {"ui/.vite/manifest.json"} == MODULES, ("Unexpected runtime delta", delta)
    assert json.loads((C / "coach-browser-extension/manifest.json").read_text())["version"] == "0.5.0"
    assert not git(C, "diff", BASE, args.release, "--", "package-lock.json")
    plist = Path.home() / "Library/LaunchAgents/com.liz.devspace.plist"
    launch = plistlib.loads(plist.read_bytes())
    assert launch["WorkingDirectory"] == str(P) and launch["KeepAlive"] is True
    assert launch["EnvironmentVariables"]["DEVSPACE_OPENCODE_TASK_SESSIONS"] == "true"
    preflight, health_before = idle(), local("/healthz")
    protected = [plist, Path.home() / ".devspace/config.json", S / "coach-current-pairing.json", S / "coach-pairing-token"]
    protected.extend(p for directory in ["coach-routes", "coach-app-thread-bindings", "coach-app-thread-owners", "native-outbound"]
                     for p in (S / directory).rglob("*") if p.is_file() and not p.name.endswith(("-wal", "-shm", "-journal")))
    report = {"status": "PREFLIGHT_PASS", "candidateCommit": args.release, "mainBefore": BASE, "preflight": preflight,
              "scriptSha256": sha(Path(__file__)), "protectedBefore": {str(p): sha(p) for p in protected if p.exists()},
              "runtimeBefore": before, "extensionBefore": inventory(P / "coach-browser-extension"),
              "untrackedBefore": {p: sha(P / p) for p in git(P, "ls-files", "--others", "--exclude-standard").splitlines()},
              "files": {}, "noDispatch": True, "noHistoricalReplay": True, "noConsentMutation": True, "noPush": True}
    if not args.apply:
        print(json.dumps({"status": report["status"], "preflight": preflight, "runtimeModules": len(MODULES)}, indent=2))
        return

    def save():
        (e / "deployment.json").write_text(json.dumps(report, indent=2) + "\n")
        (e / "deployment.json").chmod(0o600)

    with (e / "deployment.json").open("x") as f:
        json.dump(report, f)
    try:
        backup = e / "backup-private"
        backup.mkdir(mode=0o700)
        for name in DBS:
            with ro(S / name) as source, sqlite3.connect(backup / name) as target:
                source.backup(target)
                assert target.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
            (backup / name).chmod(0o600)
        for i, name in enumerate(report["protectedBefore"]):
            shutil.copy2(name, backup / ("protected-" + str(i)))
            (backup / ("protected-" + str(i))).chmod(0o600)
        for name in git(C, "diff", "--name-only", BASE, args.release).splitlines() + ["dist/" + p for p in sorted(MODULES)]:
            old, new = P / name, C / name
            assert new.is_file() and not new.is_symlink() and not old.is_symlink()
            for folder, source in [("release", new)] + ([("backup", old)] if old.exists() else []):
                dest = e / folder / name
                dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(source, dest)
            report["files"][name] = {"before": sha(old) if old.exists() else None, "after": sha(new)}
        report["status"] = "BACKUP_VERIFIED_MERGE_PENDING"
        save()
        assert idle() == preflight
        subprocess.run(["git", "merge", "--ff-only", args.release], cwd=P, check=True)
        report["status"] = "MERGED_RUNTIME_PENDING"
        save()
        for name in MODULES:
            target = P / "dist" / name
            assert (sha(target) if target.exists() else None) == report["files"]["dist/" + name]["before"]
            temp = target.with_name(target.name + ".handoff050-new")
            assert not temp.exists()
            shutil.copy2(e / "release" / "dist" / name, temp)
            os.replace(temp, target)
        for name, record in report["files"].items():
            assert sha(P / name) == record["after"]
        assert idle() == preflight
        report["restartRequestedAt"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
        report["status"] = "FILES_READY_RESTART_PENDING"
        save()
        subprocess.run(["launchctl", "kill", "SIGTERM", f"gui/{os.getuid()}/com.liz.devspace"], check=True)
        report["status"] = "RESTART_REQUESTED_VERIFY_PENDING"
        save()
        for _ in range(120):
            try:
                health = local("/healthz")
                if health["ok"] and health["bootId"] != preflight["bootId"]:
                    break
            except (OSError, ValueError):
                pass
            time.sleep(.5)
        else:
            raise RuntimeError("No healthy new boot; inspect receipt, do not restart again")
        public = get("https://mcp.workspaceport.com/healthz")
        assert health["bootId"] == public["bootId"] and health["schemaFingerprint"] == public["schemaFingerprint"]
        assert health["tools"] == health_before["tools"] + ADDED_TOOLS
        assert "opencode-work-handoff-v1+" in health["schemaRevision"]
        assert {name: sha(Path(name)) for name in report["protectedBefore"]} == report["protectedBefore"]
        assert {p: sha(P / p) for p in git(P, "ls-files", "--others", "--exclude-standard").splitlines()} == report["untrackedBefore"]
        expected = {**before, **{m: report["files"]["dist/" + m]["after"] for m in MODULES}}
        assert inventory(P / "dist") == expected
        assert inventory(P / "coach-browser-extension") == inventory(C / "coach-browser-extension")
        assert not git(P, "status", "--porcelain", "--untracked-files=no")
        assert json.loads((Path.home() / ".devspace/config.json").read_text())["worktreeRoot"] == "/Users/liz/agy/worktrees"
        report["historicalAudit"] = audit(e, datetime.datetime.fromisoformat(report["restartRequestedAt"]).timestamp())
        report.update(status="DEPLOYED_RESTARTED_VERIFIED", healthAfter={k: health[k] for k in
            ["ok", "bootId", "tools", "schemaRevision", "schemaFingerprint"]}, runtimeModulesUpdated=len(MODULES),
            serviceRestartRequests=1, extensionFilesInstalled="0.5.0", extensionReloadVerified=False,
            realReceivingTurnConfirmed=False, realWebGptAck=False)
    except Exception as error:
        report.update(status="INCOMPLETE_INSPECT_BEFORE_RETRY", error=str(error))
        raise
    finally:
        save()
    print(json.dumps({k: report[k] for k in ["status", "candidateCommit", "healthAfter", "extensionReloadVerified"]}, indent=2))


if __name__ == "__main__":
    main()
