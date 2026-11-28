import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { open, readFile, writeFile } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";
import { requireDemoServices } from "./isolated-services.mjs";

await requireDemoServices(true);
const pidFile = ".orth-data/governance.pid";
const pid = Number(await readFile(pidFile, "utf8"));
const app = process.env.ORTH_APPLICATION_API_ORIGIN;
const ops = process.env.ORTH_OPERATIONS_ORIGIN;
const gov = process.env.ORTH_GOVERNANCE_API_URL;
const port = new URL(gov).port;
const auth = "Basic " + Buffer.from(process.env.ORTH_OPERATOR_USER + ":" + process.env.ORTH_OPERATOR_PASSWORD).toString("base64");
const endpoints = [
  "/api/v1/prices/aj_8ccf6bc8657afcaaa14a3a3e901056fc",
  "/api/v1/catalog/quotes/cp_hb_gh_hd2024_1_9734",
  "/api/v1/catalog/entities/insurance/C03440110714145018840000015"
];
async function snapshots() {
  return Promise.all(endpoints.map(async path => {
    const response = await fetch(app + path);
    assert.equal(response.status, 200, path);
    const bytes = new Uint8Array(await response.arrayBuffer());
    return { path, status: response.status, sha256: createHash("sha256").update(bytes).digest("hex") };
  }));
}
async function retry(check) {
  for (let i = 0; i < 40; i++) {
    try { if (await check()) return; } catch { /* Retry while the service changes state. */ }
    await setTimeout(250);
  }
  throw new Error("治理服务未达到预期状态");
}
const before = await snapshots();
if (process.env.ORTH_ACCEPTANCE_PROFILE === "issue16-official") {
  // Keep the foreground preview's child process and role bound to the same PID.
  process.kill(pid, "SIGSTOP");
  try {
    const [operations, customer] = await Promise.all([
      fetch(ops + "/ops/replay", { headers: { authorization: auth } }), snapshots()
    ]);
    assert.equal(operations.status, 502);
    assert.deepEqual(customer, before);
    console.log(JSON.stringify({ governance: operations.status, customer }, null, 2));
  } finally {
    process.kill(pid, "SIGCONT");
    await retry(async () => (await fetch(new URL("replay", gov), { headers: { authorization: auth } })).status === 204);
    console.log("governance restored");
  }
  process.exit(0);
}
process.kill(pid, "SIGTERM");
try {
  await retry(async () => (await fetch(ops + "/ops/replay", { headers: { authorization: auth } })).status === 502);
  const offline = await snapshots();
  assert.deepEqual(offline, before);
  console.log(JSON.stringify({ governance: 502, customer: offline }, null, 2));
} finally {
  const log = await open(".orth-data/evidence/governance.log", "a");
  try {
    const service = spawn(process.execPath, ["src/start-governance.ts"], {
      env: { ...process.env, PORT: port }, stdio: ["ignore", log.fd, log.fd], detached: true
    });
    service.unref();
    await writeFile(pidFile, service.pid + "\n");
    await retry(async () => (await fetch(new URL("replay", gov), { headers: { authorization: auth } })).status === 204);
    console.log("governance restored");
  } finally {
    await log.close();
  }
}
