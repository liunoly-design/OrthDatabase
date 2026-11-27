import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { Pool } from "pg";

function listeners(port) {
  return execFileSync("lsof", ["-nP", "-iTCP:" + port, "-sTCP:LISTEN", "-t"], { encoding: "utf8" }).trim().split(/\s+/);
}

export async function requireDemoServices(includeOperations = false) {
  const database = new URL(process.env.DATABASE_URL);
  const governance = new URL(process.env.ORTH_GOVERNANCE_API_URL);
  const app = new URL(process.env.ORTH_APPLICATION_API_ORIGIN);
  assert.equal(database.href, "postgresql://127.0.0.1:45737/orth37_demo");
  assert.equal(governance.href, "http://127.0.0.1:45738/api/governance/v1/");
  assert.equal(app.origin, "http://127.0.0.1:45740");
  const root = realpathSync(".");
  const verifyProcess = async (port, role, entry) => {
    const pid = (await readFile(resolve(".orth-data", role + ".pid"), "utf8")).trim();
    assert.deepEqual(listeners(port), [pid]);
    const args = execFileSync("ps", ["-p", pid, "-o", "command="], { encoding: "utf8" }).trim();
    assert.ok(args.endsWith(" " + entry), "Unexpected service process");
    const cwd = execFileSync("lsof", ["-a", "-p", pid, "-d", "cwd", "-Fn"], { encoding: "utf8" });
    assert.ok(cwd.split("\n").includes("n" + root), "Unexpected service working directory");
    return pid;
  };
  const govPid = await verifyProcess(45738, "governance", "src/start-governance.ts");
  const appPid = await verifyProcess(45740, "application", "src/application/start.ts");
  function verifyEnvironment(pid, variable, expected) {
    const environment = execFileSync("ps", ["eww", "-p", pid, "-o", "command="], { encoding: "utf8" });
    assert.ok(environment.split(/\s+/).includes(variable + "=" + expected),
      "Incorrect isolated service variable " + variable);
  }
  for (const [variable, user] of [
    ["ORTH_GOVERNANCE_DATABASE_URL", "orth37_governance"],
    ["ORTH_PUBLISHER_DATABASE_URL", "orth37_publisher"]
  ]) {
    const expected = "postgresql://" + user + "@127.0.0.1:45737/orth37_demo";
    assert.ok(process.env[variable] === expected, "Incorrect local configuration " + variable);
    verifyEnvironment(govPid, variable, expected);
  }
  if (includeOperations) {
    assert.equal(new URL(process.env.ORTH_OPERATIONS_ORIGIN).origin, "http://127.0.0.1:45739");
    const opsPid = await verifyProcess(45739, "operations", "src/start-operations.ts");
    verifyEnvironment(opsPid, "ORTH_GOVERNANCE_API_URL", governance.href);
  }
  const authorization = "Basic " + Buffer.from(process.env.ORTH_OPERATOR_USER + ":" + process.env.ORTH_OPERATOR_PASSWORD).toString("base64");
  const governanceRead = includeOperations ? new URL("/ops/replay/data/batches", process.env.ORTH_OPERATIONS_ORIGIN)
    : new URL("candidates", governance);
  const checks = await Promise.all([fetch(governanceRead, { headers: { authorization } }),
    fetch(new URL("/api/v1/prices/aj_8ccf6bc8657afcaaa14a3a3e901056fc", app))]);
  for (const response of checks) { assert.ok(response.ok || response.status === 404); await response.body?.cancel(); }
  const pool = new Pool({ connectionString: database.href });
  try {
    const { rows } = await pool.query(`SELECT datname, usename, client_port FROM pg_stat_activity
      WHERE datname = current_database() AND client_addr = inet '127.0.0.1'`);
    for (const [pid, user] of [[govPid, "orth37_governance"], [appPid, "orth37_application"]]) {
      const connections = execFileSync("lsof", ["-nP", "-a", "-p", pid, "-iTCP", "-sTCP:ESTABLISHED", "-Fn"], { encoding: "utf8" });
      const ports = [...connections.matchAll(/^n127\.0\.0\.1:(\d+)->127\.0\.0\.1:45737$/gm)].map(match => Number(match[1]));
      assert.ok(rows.some(row => row.usename === user && ports.includes(row.client_port)), "Service is not connected to the isolated DB");
    }
  } finally {
    await pool.end();
  }
}
