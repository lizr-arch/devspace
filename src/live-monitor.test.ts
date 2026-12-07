import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { get } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "./config.js";
import {
  LiveRequestMonitor,
  ProcessResourceMonitor,
  calculateLoadAssessment,
  isLocalMonitorHost,
  liveMonitorHtml,
} from "./live-monitor.js";
import { createServer } from "./server.js";

assert.equal(isLocalMonitorHost("localhost"), true);
assert.equal(isLocalMonitorHost("localhost:7676"), true);
assert.equal(isLocalMonitorHost("127.0.0.1:7676"), true);
assert.equal(isLocalMonitorHost("[::1]:7676"), true);
assert.equal(isLocalMonitorHost("mcp.workspaceport.com"), false);
assert.equal(isLocalMonitorHost("127.0.0.1.evil.example"), false);
assert.equal(isLocalMonitorHost(undefined), false);

const resourceMonitor = new ProcessResourceMonitor();
const hostSnapshot = resourceMonitor.snapshot();
assert.equal(hostSnapshot.processCpuPercent, 0);
assert.equal(hostSnapshot.systemCpuPercent, 0);
assert.equal(typeof hostSnapshot.cpuCount, "number");
assert.ok(hostSnapshot.cpuCount >= 1);
assert.equal(typeof hostSnapshot.loadAverage.one, "number");
assert.equal(typeof hostSnapshot.loadAverage.five, "number");
assert.equal(typeof hostSnapshot.loadAverage.fifteen, "number");
assert.ok(
  hostSnapshot.swapUsedPercent === null ||
    typeof hostSnapshot.swapUsedPercent === "number",
);
assert.ok(
  hostSnapshot.swapUsedMiB === null ||
    typeof hostSnapshot.swapUsedMiB === "number",
);
assert.ok(
  hostSnapshot.memoryPressureFreePercent === null ||
    typeof hostSnapshot.memoryPressureFreePercent === "number",
);
resourceMonitor.close();

const monitor = new LiveRequestMonitor();
const finishFirst = monitor.begin("/mcp", 100_000);
const finishSecond = monitor.begin("/mcp", 100_100);
monitor.begin("/monitor/api", 100_200)(200, 1);

let snapshot = monitor.snapshot(100_500);
assert.equal(snapshot.mcp.inFlight, 2);
assert.equal(snapshot.mcp.peakInFlight, 2);
assert.equal(snapshot.mcp.total, 2);
assert.equal(snapshot.http.total, 2);
assert.equal(snapshot.mcp.perMinute, 2);
assert.equal(
  snapshot.mcpRequestsPerSecond.reduce((total, value) => total + value, 0),
  2,
);

finishFirst(200, 80);
finishFirst(500, 90);
finishSecond(500, 120);
snapshot = monitor.snapshot(100_600);
assert.equal(snapshot.mcp.inFlight, 0);
assert.equal(snapshot.mcp.completed, 2);
assert.equal(snapshot.mcp.errors, 1);
assert.equal(snapshot.mcp.averageLatencyMs, 100);
assert.equal(snapshot.mcp.p50LatencyMs, 80);
assert.equal(snapshot.mcp.p95LatencyMs, 120);
assert.equal(snapshot.mcp.p99LatencyMs, 120);
assert.equal(snapshot.mcp.errorRatePercent, 50);

const assessment = calculateLoadAssessment({
  requests: snapshot,
  resources: {
    processCpuPercent: 12,
    processCpuAverage15s: 12,
    systemCpuPercent: 18,
    systemCpuAverage15s: 18,
    eventLoopP95Ms: 4,
    eventLoopMaxMs: 8,
    rssMiB: 180,
    heapUsedMiB: 70,
    heapTotalMiB: 110,
    externalMiB: 4,
    systemMemoryUsedPercent: 60,
    systemMemoryAvailableMiB: 6_000,
    systemMemoryTotalMiB: 16_000,
    memoryPressureFreePercent: 34,
    cpuCount: 10,
    loadAverage: { one: 1.5, five: 2, fifteen: 2.5 },
    swapUsedMiB: 0,
    swapTotalMiB: 0,
    swapUsedPercent: 0,
    rssGrowthMiBPerMinute: 0,
    history: [],
  },
  jobs: { active: 1, maxConcurrent: 2 },
});
assert.equal(assessment.score, 100);
assert.equal(assessment.level, "saturated");
assert.match(assessment.reasons.join(" "), /错误与超时/);

snapshot = monitor.snapshot(161_000);
assert.equal(snapshot.mcp.perMinute, 0);
assert.equal(
  snapshot.mcpRequestsPerSecond.reduce((total, value) => total + value, 0),
  0,
);

const html = liveMonitorHtml();
assert.match(html, /DevSpace Live Monitor/);
assert.match(html, /负载分数是保守的启发式信号/);
assert.match(html, /resource-chart/);
assert.match(html, /调用参数/);
assert.match(html, /项目门禁/);
assert.match(html, /服务故障/);
assert.match(html, /events-invocation/);
assert.match(html, /events-project_gate/);
assert.match(html, /events-service/);
assert.match(html, /setInterval\(refresh,1000\)/);
assert.doesNotMatch(html, /https?:\/\//);

const tempRoot = mkdtempSync(join(tmpdir(), "devspace-live-monitor-test-"));
const config = loadConfig({
  DEVSPACE_CONFIG_DIR: join(tempRoot, "config"),
  DEVSPACE_ALLOWED_ROOTS: process.cwd(),
  DEVSPACE_OAUTH_OWNER_TOKEN: "test-owner-token-that-is-long-enough",
  DEVSPACE_PUBLIC_BASE_URL: "https://mcp.workspaceport.com",
  DEVSPACE_STATE_DIR: join(tempRoot, "state"),
  DEVSPACE_WORKTREE_ROOT: join(tempRoot, "worktrees"),
  DEVSPACE_WIDGETS: "off",
  DEVSPACE_LOG_LEVEL: "silent",
  DEVSPACE_LOG_REQUESTS: "0",
  DEVSPACE_LOG_TOOL_CALLS: "0",
});
const running = createServer(config);
const httpServer = running.app.listen(0, "127.0.0.1");
try {
  await once(httpServer, "listening");
  const address = httpServer.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const page = await fetch(`${baseUrl}/monitor`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type") ?? "", /text\/html/);
  assert.equal(page.headers.get("cache-control"), "no-store");
  assert.match(
    page.headers.get("content-security-policy") ?? "",
    /frame-ancestors 'none'/,
  );

  const api = await fetch(`${baseUrl}/monitor/api`);
  assert.equal(api.status, 200);
  const payload = (await api.json()) as {
    service: { name: string };
    requests: { mcp: { total: number } };
    load: { score: number; level: string };
    eventLoop: { p95Ms: number; maxMs: number };
    system: {
      disk: { availableGiB: number };
      cpuCount: number;
      loadAverage: { one: number; five: number; fifteen: number };
      swapUsedPercent: number | null;
      memoryPressureFreePercent: number | null;
    };
    resourceHistory: unknown[];
    errors: {
      recent: Array<{ code: string; category: string }>;
      persisted: boolean;
    };
    jobs: { recentFailures: unknown[] };
  };
  assert.equal(payload.service.name, "devspace");
  assert.equal(payload.requests.mcp.total, 0);
  assert.equal(typeof payload.load.score, "number");
  assert.match(payload.load.level, /^(idle|light|busy|saturated)$/);
  assert.equal(typeof payload.eventLoop.p95Ms, "number");
  assert.equal(typeof payload.eventLoop.maxMs, "number");
  assert.equal(typeof payload.system.disk.availableGiB, "number");
  assert.equal(typeof payload.system.cpuCount, "number");
  assert.equal(typeof payload.system.loadAverage.one, "number");
  assert.ok(
    payload.system.swapUsedPercent === null ||
      typeof payload.system.swapUsedPercent === "number",
  );
  assert.ok(
    payload.system.memoryPressureFreePercent === null ||
      typeof payload.system.memoryPressureFreePercent === "number",
  );
  assert.equal(
    typeof (payload.resourceHistory[0] as { eventLoopMaxMs?: unknown })
      .eventLoopMaxMs,
    "number",
  );
  assert.ok(payload.resourceHistory.length >= 1);
  assert.equal(payload.errors.persisted, true);
  assert.ok(Array.isArray(payload.jobs.recentFailures));

  const missing = await fetch(`${baseUrl}/definitely-missing`);
  assert.equal(missing.status, 404);
  const afterMissing = (await (
    await fetch(`${baseUrl}/monitor/api`)
  ).json()) as {
    errors: {
      recent: Array<{ code: string; category: string; message: string }>;
    };
  };
  assert.equal(afterMissing.errors.recent[0]?.code, "HTTP_404");
  assert.equal(afterMissing.errors.recent[0]?.category, "invocation");
  assert.equal(
    afterMissing.errors.recent[0]?.message,
    "GET /other returned 404",
  );

  assert.equal(
    await requestStatusWithHost(
      address.port,
      "/monitor",
      "mcp.workspaceport.com",
    ),
    404,
  );
  assert.equal(
    await requestStatusWithHost(address.port, "/monitor", "127.0.0.1", {
      "cf-ray": "test-ray",
    }),
    404,
  );
} finally {
  httpServer.close();
  await once(httpServer, "close");
  // close() is async (observer/SSE stores); awaiting it releases the SQLite
  // handles that otherwise block temp-dir removal on Windows.
  await running.close();
  rmSync(tempRoot, { recursive: true, force: true });
}

console.log("live monitor tests passed");

async function requestStatusWithHost(
  port: number,
  path: string,
  host: string,
  headers: Record<string, string> = {},
): Promise<number> {
  return await new Promise((resolve, reject) => {
    const request = get(
      { hostname: "127.0.0.1", port, path, headers: { host, ...headers } },
      (response) => {
        response.resume();
        response.once("end", () => resolve(response.statusCode ?? 0));
      },
    );
    request.once("error", reject);
  });
}
