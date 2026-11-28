import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { hostname, cpus, totalmem, release } from "node:os";
import { mkdir, writeFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { setTimeout } from "node:timers/promises";
import { resolve } from "node:path";
import { Pool } from "pg";

const [workbook, manifest, originals, evidence, mode] = process.argv.slice(2);
const capacityOnly = mode === "--capacity-only";
assert.ok(!mode || capacityOnly);
assert.ok(evidence, "usage: capacity.mjs <湖北原件> <混合清单> <原件目录> <证据目录>");
await mkdir(evidence, { recursive: true });
const app = new URL(process.env.ORTH_APPLICATION_API_ORIGIN);
const gov = new URL(process.env.ORTH_GOVERNANCE_API_URL);
const data = new URL(process.env.DATABASE_URL);
assert.ok([app, gov, data].every(url => url.hostname === "127.0.0.1"));
assert.ok(data.pathname.startsWith("/orth37_capacity"));
if (capacityOnly) {
  assert.match(data.pathname, /^\/orth37_capacity_16_(before|after)(_paced)?$/);
  assert.equal(data.port, "45670");
  assert.equal(app.port, "45671");
  assert.equal(gov.port, "45672");
  assert.equal(process.env.ORTH37_REQUESTS ?? "12", "12");
}
const pool = new Pool({ connectionString: data.toString() });
const requestsPerOperation = Number(process.env.ORTH37_REQUESTS ?? 12);
const cadenceMs = capacityOnly && data.pathname.endsWith("_paced") ? 240 : 0;
const authorization = "Basic " + Buffer.from(process.env.ORTH_OPERATOR_USER + ":" + process.env.ORTH_OPERATOR_PASSWORD).toString("base64");
const workerData = new URL(data);
workerData.username = "orth37_worker";
const priceId = n => "aj_" + createHash("md5").update("orth37/capacity/" + n).digest("hex");
const price = priceId(1);
const code = "00000000000463";

async function request(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000), ...(url.origin === gov.origin ? { headers: { authorization } } : {}) });
  if (!response.ok) throw new Error("HTTP " + response.status + " " + url.pathname);
  return response.json();
}
const searchUrl = query => new URL("/api/v1/catalog/search?" + new URLSearchParams(query), app);
const priceUrl = query => new URL("/api/v1/prices?" + new URLSearchParams(query), app);
const origin = id => new URL("prices/" + id + "/origin", gov);
const operations = {
  exact_code: [searchUrl({ di: code }), data => assert.ok(data.items.some(row => row.udi_di.includes(code)))],
  chinese_fuzzy: [priceUrl({ q: "天津正天" }), data => assert.ok(data.prices.length)],
  multi_filters: [priceUrl({ q: "髋关节", region: "湖南省", round_id: "GH-HD2024-1", published_group: "扩容组 2" }),
    data => assert.ok(data.prices.length && data.prices.every(row => row.region === "湖南省" &&
      row.round_id === "GH-HD2024-1" && row.published_group === "扩容组 2" && row.product_system.includes("髋关节")))],
  classification: [searchUrl({ category: "髋关节", kind: "products" }), data => assert.ok(data.items.length)],
  history: [new URL("/api/v1/prices/" + price + "?include_correction=1", app), data => assert.equal(data.superseded_by_price_id, priceId(2))],
  original_fields: [origin(price), data => assert.ok(data.history.revisions.length && data.candidates[0].original_rows.length)]
};
const first = await request(priceUrl({ q: "天津正天" }));
assert.ok(first.next_cursor);
operations.cursor = [priceUrl({ q: "天津正天", after: first.next_cursor }),
  data => {
    assert.ok(data.prices.length && data.prices.every(row => row.price_id > first.next_cursor));
    assert.equal(new Set(data.prices.map(row => row.price_id)).size, data.prices.length);
    assert.deepEqual(data.filters, first.filters);
  }];

function worker(...args) {
  const running = spawn(process.execPath, ["src/start-catalog-worker.ts", ...args], {
    env: { ...process.env, ORTH_WORKER_DATABASE_URL: workerData.toString() }, stdio: ["ignore", "pipe", "pipe"]
  });
  const buffers = { stdout: "", stderr: "" };
  running.stdout.on("data", data => { buffers.stdout += data; });
  running.stderr.on("data", data => { buffers.stderr += data; });
  const result = new Promise((resolve, reject) => {
    running.on("error", reject);
    running.on("close", code => resolve({ ...buffers, code }));
  });
  return { running, result };
}

const servicePids = [app, gov].flatMap(url =>
  execFileSync("lsof", ["-nP", "-iTCP:" + url.port, "-sTCP:LISTEN", "-t"], { encoding: "utf8" }).trim().split(/\s+/));
const probeAttempt = async since => (await pool.query(`
  SELECT attempt_id, phase, processed_rows, started_at, finished_at
  FROM orth_governance.catalog_replay_attempt WHERE started_at >= $1 ORDER BY started_at DESC LIMIT 1
`, [since])).rows[0];
async function capture(running, since) {
  const { rows } = await pool.query("SELECT pid FROM pg_stat_activity WHERE datname = current_database()");
  const pids = [...servicePids, ...rows.map(row => row.pid), ...(running?.exitCode === null ? [running.pid] : [])];
  const system = execFileSync("ps", ["-p", pids.join(","), "-o", "pid,ppid,%cpu,rss,comm"], { encoding: "utf8" })
    .split("\n").map(row => row.trim()).filter(Boolean);
  return { at: new Date().toISOString(), attempt: since ? await probeAttempt(since) : null, system };
}

async function measure(running, since) {
  const names = Object.keys(operations);
  const samples = Object.fromEntries(names.map(name => [name, { ok: [], problems: [], windows: [] }]));
  const queue = Array.from({ length: requestsPerOperation }, () => names).flat();
  let index = 0;
  let windowStart;
  async function run() {
    while (index < queue.length) {
      const position = index++;
      const delay = windowStart + cadenceMs * position - performance.now();
      if (delay > 0) await setTimeout(delay);
      const name = queue[position];
      const [url, validate] = operations[name];
      const entry = samples[name];
      const start = performance.now();
      const started = new Date();
      let kind = "request";
      try {
        const data = await request(url);
        kind = "validation";
        validate(data);
        entry.ok.push(performance.now() - start);
      } catch (error) {
        entry.problems.push({ kind, error: error.message });
      } finally {
        entry.windows.push({ start: started, end: new Date(), workerAlive: running?.exitCode === null });
      }
    }
  }
  const resources = [await capture(running, since)];
  let sampling = Promise.resolve();
  const interval = setInterval(() => {
    sampling = sampling.then(async () => { resources.push(await capture(running, since)); });
  }, 1_000);
  windowStart = performance.now();
  try { await Promise.all([run(), run()]); } finally { clearInterval(interval); }
  const windowMs = performance.now() - windowStart;
  await sampling;
  resources.push(await capture(running, since));
  return { windowMs, resources, results: Object.fromEntries(Object.entries(samples).map(([name, sample]) => {
    const sorted = sample.ok.sort((a, b) => a - b);
    const count = sample.ok.length + sample.problems.length;
    return [name, { count, p50_ms: Number(sorted[Math.ceil(sorted.length * .50) - 1]?.toFixed(2)) || null,
      p95_ms: Number(sorted[Math.ceil(sorted.length * .95) - 1]?.toFixed(2)) || null,
      errors: sample.problems.length, error_rate: sample.problems.length / count,
      overlap: sample.windows.filter(window => window.workerAlive).length, problems: sample.problems, windows: sample.windows }];
  })) };
}

try {
  const baseline = await measure();
  const bad = await worker(manifest).result;
  assert.notEqual(bad.code, 0);
  assert.ok(bad.stderr.includes("SHA-256"), bad.stderr);
  await request(new URL("/api/v1/prices/" + price, app));
  const started = new Date();
  const active = worker(workbook);
  let attempt;
  for (let tries = 0; tries < 120; tries++) {
    await setTimeout(300);
    attempt = await probeAttempt(started);
    if (attempt?.phase === "staging" && attempt.processed_rows > 0) break;
    assert.equal(active.running.exitCode, null, "Worker finished before staging began");
  }
  assert.equal(attempt?.phase, "staging");
  assert.ok(attempt.processed_rows > 0);
  const concurrent = await measure(active.running, started);
  const importResult = await active.result;
  assert.equal(importResult.code, 0, importResult.stderr);
  const completed = await probeAttempt(started);
  assert.equal(completed.attempt_id, attempt.attempt_id);
  assert.equal(completed.phase, "imported");
  assert.ok(completed.processed_rows > attempt.processed_rows);
  if (cadenceMs) {
    const first = concurrent.resources[0].attempt;
    const last = concurrent.resources.at(-1).attempt;
    assert.equal(last.phase, "staging");
    assert.ok(last.processed_rows > first.processed_rows, "The paced window must include staging progress");
  }
  for (const [name, result] of Object.entries(concurrent.results)) {
    result.duringImport = result.windows.filter(window => window.end <= completed.finished_at).length;
    assert.ok(result.duringImport > 0, name + " did not complete during ingestion");
  }
  const mixedReplays = [];
  if (!capacityOnly) {
    const mixed = await worker("--mixed-replay", manifest, originals).result;
    assert.equal(mixed.code, 0, mixed.stderr);
    const repeated = await worker("--mixed-replay", manifest, originals).result;
    assert.equal(repeated.code, 0, repeated.stderr);
    const a = JSON.parse(mixed.stdout), b = JSON.parse(repeated.stdout);
    assert.equal(a.id, b.id);
    assert.equal(b.replayed, true);
    mixedReplays.push(a, b);
  }
  const runs = await pool.query(`SELECT phase, processed_rows, started_at, finished_at,
    EXTRACT(EPOCH FROM (finished_at - started_at)) AS seconds, error
    FROM orth_governance.catalog_replay_attempt ORDER BY started_at`);
  const usage = await pool.query(`SELECT pg_database_size(current_database()) AS bytes,
    (SELECT count(*) FROM orth_catalog.price_record) AS price_rows,
    (SELECT count(*) FROM orth_catalog.publication_revision) AS price_revisions,
    (SELECT count(*) FROM orth_governance.mixed_replay_row) AS raw_rows`);
  const pricePlan = await pool.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
    SELECT price_id FROM orth_catalog.price_search_v1
    WHERE region='湖南省' AND round_id='GH-HD2024-1' AND published_group='扩容组 2'
      AND strpos(lower(product_system), '髋关节') > 0 ORDER BY price_id LIMIT 31`);
  const exactPlan = await pool.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
    SELECT price_id FROM orth_catalog.price_v1 WHERE price_id=$1`, [price]);
  const filterPlan = await pool.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)
    SELECT array_agg(DISTINCT round_id ORDER BY round_id), array_agg(DISTINCT published_group ORDER BY published_group)
    FROM orth_catalog.price_search_v1`);
  const report = { condition: { host: hostname(), release: release(), cpu: cpus()[0]?.model, logicalCpus: cpus().length,
    totalMem: totalmem(), node: process.version, clients: 2, requestsPerOperation, cadenceMs }, baseline, concurrent,
    attempts: runs.rows, database: usage.rows[0], mixed: mixedReplays, plans: { pricePlan: pricePlan.rows, exactPlan: exactPlan.rows, filterPlan: filterPlan.rows } };
  await writeFile(resolve(evidence, "capacity.json"), JSON.stringify(report, null, 2));
  const withoutWindows = phase => Object.fromEntries(Object.entries(phase.results).map(([name, { windows, ...result }]) => [name, result]));
  console.log(JSON.stringify({ condition: report.condition, baseline: withoutWindows(baseline), concurrent: withoutWindows(concurrent),
    attempts: report.attempts, database: report.database, mixed: report.mixed }, null, 2));
  assert.ok(Object.values(concurrent.results).every(entry =>
    capacityOnly ? entry.duringImport === requestsPerOperation : entry.overlap > 0),
  "Not all required requests completed during ingestion");
  assert.ok([baseline, concurrent].every(phase => Object.values(phase.results).every(entry => !entry.errors)), "API errors observed");
} finally {
  await pool.end();
}
