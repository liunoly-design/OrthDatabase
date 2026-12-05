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
  const issue16 = process.env.ORTH_ACCEPTANCE_PROFILE === "issue16-official";
  const issue17 = process.env.ORTH17_REPLAY === "1";
  const issue17Port = Number(process.env.ORTH17_PORT_BASE ?? 45720);
  const [dbPort, appPort, govPort, opsPort] = issue17 ? [issue17Port, issue17Port + 1, issue17Port + 2, issue17Port + 3] :
    issue16 ? [45670, 45674, 45675, 45676] : [45737, 45740, 45738, 45739];
  const rolePrefix = issue17 ? "orth17_" : issue16 ? "orth16_" : "orth37_";
  const dbName = issue17 ? "orth17" : issue16 ? "orth16_official" : "orth37_demo";
  const dbAddress = "127.0.0.1:" + dbPort + "/" + dbName;
  const local = port => "http://127.0.0.1:" + port;
  const database = new URL(process.env.DATABASE_URL);
  const governance = new URL(process.env.ORTH_GOVERNANCE_API_URL);
  const app = new URL(process.env.ORTH_APPLICATION_API_ORIGIN);
  assert.equal(database.href, "postgresql://" + (issue17 || issue16 ? rolePrefix + "owner@" : "") + dbAddress);
  assert.equal(governance.href, local(govPort) + "/api/governance/v1/");
  assert.equal(app.origin, local(appPort));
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
  const govPid = await verifyProcess(govPort, "governance", issue17 ? "dist/governance/start-governance.js" : "src/start-governance.ts");
  const appPid = await verifyProcess(appPort, "application", issue17 ? "dist/application/application/start.js" : "src/application/start.ts");
  function verifyEnvironment(pid, variable, expected) {
    const environment = execFileSync("ps", ["eww", "-p", pid, "-o", "command="], { encoding: "utf8" });
    assert.ok(environment.split(/\s+/).includes(variable + "=" + expected),
      "Incorrect isolated service variable " + variable);
  }
  for (const [variable, user] of [
    ["ORTH_GOVERNANCE_DATABASE_URL", rolePrefix + "governance"],
    ["ORTH_PUBLISHER_DATABASE_URL", rolePrefix + "publisher"]
  ]) {
    const expected = "postgresql://" + user + "@" + dbAddress;
    assert.ok(process.env[variable] === expected, "Incorrect local configuration " + variable);
    if (!issue16) verifyEnvironment(govPid, variable, expected);
  }
  if (includeOperations) {
    assert.equal(new URL(process.env.ORTH_OPERATIONS_ORIGIN).origin, local(opsPort));
    const opsPid = await verifyProcess(opsPort, "operations", issue17 ? "dist/operations/start-operations.js" : "src/start-operations.ts");
    if (!issue16) verifyEnvironment(opsPid, "ORTH_GOVERNANCE_API_URL", governance.href);
  }
  const authorization = "Basic " + Buffer.from(process.env.ORTH_OPERATOR_USER + ":" + process.env.ORTH_OPERATOR_PASSWORD).toString("base64");
  const governanceRead = includeOperations ? new URL("/ops/replay/data/batches", process.env.ORTH_OPERATIONS_ORIGIN)
    : new URL("candidates", governance);
  const checks = await Promise.all([fetch(governanceRead, { headers: { authorization } }),
    fetch(new URL("/api/v1/prices/aj_8ccf6bc8657afcaaa14a3a3e901056fc", app))]);
  if (issue16) assert.equal(checks[0].status, 200, "The isolated operations upstream must answer successfully");
  for (const response of checks) {
    assert.ok(response.ok || response.status === 404);
    await response.body?.cancel();
  }
  const pool = new Pool({ connectionString: database.href });
  try {
    const { rows } = await pool.query(`SELECT datname, usename, client_port FROM pg_stat_activity
      WHERE datname = current_database() AND client_addr = inet '127.0.0.1'`);
    for (const [pid, user] of [[govPid, rolePrefix + "governance"], [appPid, rolePrefix + "application"]]) {
      const connections = execFileSync("lsof", ["-nP", "-a", "-p", pid, "-iTCP", "-sTCP:ESTABLISHED", "-Fn"], { encoding: "utf8" });
      const loopbackConnection = new RegExp(`^n127\\.0\\.0\\.1:(\\d+)->127\\.0\\.0\\.1:${dbPort}$`, "gm");
      const ports = [...connections.matchAll(loopbackConnection)].map(match => Number(match[1]));
      assert.ok(rows.some(row => row.usename === user && ports.includes(row.client_port)), "Service is not connected to the isolated DB");
    }
  } finally {
    await pool.end();
  }
}
