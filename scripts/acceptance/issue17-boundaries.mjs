import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { openSync, closeSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { setTimeout } from "node:timers/promises";
import { Pool } from "pg";
import { requireDemoServices } from "./isolated-services.mjs";

assert.equal(process.env.ORTH17_REPLAY, "1");
await requireDemoServices(true);
const launch = "scripts/acceptance/issue17-local.sh";
const proof = ".orth-data/evidence";
const app = process.env.ORTH_APPLICATION_API_ORIGIN;
const ops = process.env.ORTH_OPERATIONS_ORIGIN;
const gov = process.env.ORTH_GOVERNANCE_API_URL;
const authorization = "Basic " + Buffer.from(process.env.ORTH_OPERATOR_USER + ":" + process.env.ORTH_OPERATOR_PASSWORD).toString("base64");
const share = "aj_8ccf6bc8657afcaaa14a3a3e901056fc";
const probes = {
  application: app + "/api/v1/procurement/topics",
  governance: gov + "monitor/sources",
  operations: ops + "/ops/policies/data/versions"
};
const results = {};
const options = authorized => ({
  signal: AbortSignal.timeout(3_000), ...(authorized && { headers: { authorization } })
});
async function capture(url, authorized = false, code = 200) {
  const response = await fetch(url, options(authorized));
  assert.equal(response.status, code, url);
  return response.json();
}
async function responds(url, authorized) {
  const result = await fetch(url, options(authorized)).catch(() => null);
  if (!result) return false;
  await result.body?.cancel();
  return result.ok;
}
async function restart(service, run) {
  execFileSync(launch, ["stop", service]);
  try {
    assert.equal(await responds(probes[service], service !== "application"), false);
    await run();
  } finally {
    const log = openSync(proof + "/" + service + ".log", "a");
    try {
      const child = spawn(launch, [service], { detached: true, stdio: ["ignore", log, log] });
      child.unref();
    } finally {
      closeSync(log);
    }
    const limit = Date.now() + 10_000;
    while (Date.now() < limit && !await responds(probes[service], service !== "application")) await setTimeout(100);
    assert.ok(await responds(probes[service], service !== "application"), "Unable to restore " + service);
  }
}

const before = await capture(probes.application);
const oldPrice = await capture(app + "/api/v1/prices/" + share);
const policies = await capture(app + "/api/v1/policies");
assert.equal(oldPrice.amount, "5896.00");

await restart("governance", async () => {
  assert.deepEqual(await capture(probes.application), before);
  assert.deepEqual(await capture(app + "/api/v1/prices/" + share), oldPrice);
  assert.deepEqual(await capture(app + "/api/v1/policies"), policies);
  results.governance_offline = "客户专题、政策和旧分享仍与已发布投影一致";
});

const origin = await capture(gov + "prices/" + share + "/origin", true);
await restart("application", async () => {
  assert.deepEqual(await capture(gov + "prices/" + share + "/origin", true), origin);
  assert.ok(await responds(ops + "/ops/monitor", true));
  assert.ok(await responds(ops + "/ops/prices/" + share + "/origin", true));
  results.application_offline = "运营巡查、留档价格出处、发布版本可读";
});
await restart("operations", async () => {
  assert.deepEqual(await capture(probes.application), before);
  assert.deepEqual(await capture(gov + "prices/" + share + "/origin", true), origin);
  results.operations_offline = "客户与治理 API 各自可读";
});
assert.deepEqual(await capture(probes.application), before);
assert.deepEqual(await capture(app + "/api/v1/prices/" + share), oldPrice);

for (const path of ["candidates", "prices/" + share + "/origin", "monitor/sources", "feedback/items"]) {
  assert.equal((await fetch(gov + path, options(false))).status, 401);
}
assert.equal((await fetch(ops + "/ops/candidates/" + share + "/attachment", options(false))).status, 401);
assert.equal((await fetch(app + "/ops", options(true))).status, 404);
assert.equal((await fetch(ops + "/api/v1/prices", options(true))).status, 404);

const denied = {
  application: ["SELECT count(*) FROM orth_governance.import_candidate", "UPDATE orth_catalog.price_record SET amount = 1 WHERE false"],
  governance: ["SELECT count(*) FROM orth_app.web_session", "UPDATE orth_catalog.price_record SET amount = 1 WHERE false"],
  worker: ["SELECT count(*) FROM orth_app.web_session", "SELECT orth_catalog.publish_price(NULL, '验收')"],
  publisher: ["SELECT count(*) FROM orth_app.web_session", "UPDATE orth_catalog.price_record SET amount = 1 WHERE false"]
};
for (const [role, statements] of Object.entries(denied)) {
  const pool = new Pool({ connectionString: process.env["ORTH_" + role.toUpperCase() + "_DATABASE_URL"] });
  try {
    for (const statement of statements) await assert.rejects(pool.query(statement), { code: "42501" });
  } finally {
    await pool.end();
  }
}
results.authorization = "客户、运营及四个数据库角色的越权访问被拒绝";
await requireDemoServices(true);
await writeFile(proof + "/independent-services.json", JSON.stringify({ restored: Object.keys(probes), ...results }, null, 2));
