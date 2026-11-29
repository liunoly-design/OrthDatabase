import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { createGovernanceApi } from "../src/governance-api.ts";
import { createOperationsWeb } from "../src/operations-web.ts";
import { testDatabase } from "./postgres.ts";

const exec = promisify(execFile);
const sha = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

function listening(server: Server) {
  return new Promise<string>(resolve => server.on("listening", () => {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    resolve("http://127.0.0.1:" + address.port);
  }));
}

test("流式采集提交检查点、隔离坏行、跨分片对账并沿用运维权限", async t => {
  const db = await testDatabase(t);
  await db.migrate();
  const [worker, governance, publisher, application] = await Promise.all([
    db.login("orth_worker"), db.login("orth_governance"), db.login("orth_publisher"), db.login("orth_application")
  ]);
  const dir = await mkdtemp(join(tmpdir(), "orth-stream-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const input = join(dir, "input");
  const dataDir = join(dir, "evidence");
  await mkdir(input);
  const original = "只读官方留档的隔离测试";
  await writeFile(join(input, "original.xlsx"), original);
  const source = { name: "original.xlsx", publisher: "测试发布主体", version: "1",
    url: "https://example.test/source", notice: "https://example.test/notice",
    sha256: sha(original), officialMd5: createHash("md5").update(original).digest("hex") };
  const line = (n: number, key = "K" + n, value = "000" + n) => JSON.stringify({
    position: { sheet: "工作表", row: n, cell: "F" + n }, key, fields: [["原字段", value]]
  });
  const prefix = Array.from({ length: 500 }, (_, i) => line(i + 1)).join("\r\n") + "\r\n";
  const invalid = [Buffer.from('{"invalid":'), Buffer.alloc(300 * 1024, "x"), Buffer.from([0xff])];
  const stream = Buffer.concat([Buffer.from(prefix + line(501) + "\n" + line(1) + "\n" + line(503, "K2", "0002") + "\n"
    + line(504, "K3", "different") + "\n" + line(1, "K999", "conflicting position") + "\n"),
    ...invalid.flatMap(bytes => [bytes, Buffer.from("\n")]), Buffer.from(line(509, "K999"))]);
  const records = { name: "lines.ndjson", sha256: sha(stream) };
  const manifest = { format: "orth-stream-intake/1", source, parserVersion: "test/1",
    shard: { id: "fixture", first: 1, last: 510 }, records };
  const main = join(input, "manifest.json");
  await writeFile(main, JSON.stringify(manifest));
  await writeFile(join(input, records.name), stream);
  const run = (path = main) => exec(process.execPath, ["src/start-catalog-worker.ts", "--stream-intake", path, input], {
    env: { ...process.env, ORTH_WORKER_DATABASE_URL: worker.url, ORTH_DATA_DIR: dataDir }
  }).then(({ stdout }) => JSON.parse(stdout));

  await db.owner.query(`CREATE FUNCTION orth_governance.reject_stream_chunk() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.ordinal = 501 THEN RAISE EXCEPTION 'stream fixture failure'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER reject_stream_chunk BEFORE INSERT ON orth_governance.stream_intake_row
    FOR EACH ROW EXECUTE FUNCTION orth_governance.reject_stream_chunk();`);
  await assert.rejects(run(), /stream fixture failure/);
  const checkpoint = async () => (await db.owner.query(`
    SELECT id, state, source_rows, imported, next_ordinal, next_offset FROM orth_governance.stream_intake_status
  `)).rows[0];
  const partial = await checkpoint();
  assert.deepEqual(partial, { id: partial.id, state: "failed", source_rows: 500, imported: 500,
    next_ordinal: 501, next_offset: String(Buffer.byteLength(prefix)) });
  assert.equal((await db.owner.query("SELECT count(*)::int FROM orth_governance.stream_intake_identity")).rows[0].count, 1000);

  await writeFile(join(input, source.name), "新版本原件");
  await assert.rejects(run(), /SHA-256/);
  assert.deepEqual(await checkpoint(), partial);
  await writeFile(join(input, source.name), original);
  await writeFile(join(input, records.name), "更改派生记录");
  await assert.rejects(run(), /SHA-256/);
  assert.deepEqual(await checkpoint(), partial);
  await writeFile(join(input, records.name), stream);
  const changedManifest = join(input, "changed.json");
  await writeFile(changedManifest, JSON.stringify({ ...manifest, shard: { ...manifest.shard, last: 511 } }));
  await assert.rejects(run(changedManifest), /分片已登记不同/);

  await db.owner.query("DROP TRIGGER reject_stream_chunk ON orth_governance.stream_intake_row");
  const attempts = await Promise.all([run(), run()]);
  assert.deepEqual(attempts.map(attempt => attempt.replayed).sort(), [false, true]);
  for (const attempt of attempts) {
    assert.deepEqual(attempt, { id: partial.id, state: "complete", source_count: 1, expected: 510, source_rows: 509,
      imported: 502, duplicate: 2, missing: 4, conflict: 2, next_ordinal: 510,
      next_offset: String(stream.length), replayed: attempt.replayed });
  }

  async function fixture(name: string, lines: string, changes: Record<string, unknown> = {}) {
    const path = join(input, name + ".json");
    const file = { name: name + ".ndjson", sha256: sha(lines) };
    await writeFile(join(input, file.name), lines);
    await writeFile(path, JSON.stringify({ ...manifest, shard: { id: name, first: 21, last: 21 }, records: file, ...changes }));
    return run(path);
  }
  const [sibling, separate, unauthentic] = await Promise.all([
    fixture("sibling", line(1)),
    fixture("separate", line(1), { source: { ...source, version: "2" } }),
    fixture("checksum", line(700), { source: { ...source, officialMd5: "0".repeat(32) } })
  ]);
  assert.equal(sibling.duplicate, 1);
  assert.equal(separate.imported, 1);
  assert.equal(unauthentic.conflict, 1);
  const trusted = await fixture("trusted", line(700));
  assert.equal(trusted.imported, 1);
  const concurrentShards = await Promise.all([fixture("parallel-a", line(704)), fixture("parallel-b", line(704))]);
  assert.deepEqual(concurrentShards.map(batch => [batch.imported, batch.duplicate]).sort(), [[0, 1], [1, 0]]);

  const empty = await fixture("empty", "");
  assert.equal(empty.source_rows, 0);
  assert.equal(empty.missing, 1);
  await assert.rejects(fixture("overflow", line(701) + "\n" + line(702)), /超.*范围/);

  const directRecords = line(5);
  await writeFile(join(input, "direct-original.ndjson"), directRecords);
  const direct = await fixture("direct", "", { source: { ...source, url: "https://example.test/direct",
    name: "direct-original.ndjson", sha256: sha(directRecords), officialMd5: undefined }, records: undefined });
  assert.equal(direct.imported, 1);

  const api = createGovernanceApi({ pool: governance.pool, publisherPool: publisher.pool, dataDir,
    operator: { user: "test", password: "fixture" } }).listen(0, "127.0.0.1");
  t.after(() => api.close());
  const web = createOperationsWeb(new URL(await listening(api) + "/api/governance/v1/")).listen(0, "127.0.0.1");
  t.after(() => web.close());
  const url = await listening(web) + "/ops/replay";
  const headers = { authorization: "Basic " + Buffer.from("test:fixture").toString("base64") };
  const root = url + "/data/stream/batches";
  assert.equal((await fetch(root)).status, 401);
  assert.equal((await fetch(url + "?mode=stream", { headers })).status, 200);
  assert.equal((await fetch(root, { headers })).status, 200);
  const get = async (path = "", id = partial.id) => {
    const response = await fetch(root + "/" + id + path, { headers });
    assert.equal(response.status, 200);
    return response.json();
  };
  const status = await get();
  assert.equal(status.missing_tail, 1);
  assert.equal(status.source.checksum, "verified");
  assert.equal(status.records.sha256, records.sha256);
  const firstPage = await get("/rows");
  assert.equal(firstPage.rows.length, 20);
  assert.equal(firstPage.next_after, 20);
  assert.equal((await get("/rows?after=20")).rows[0].ordinal, 21);
  assert.equal((await get("/rows?status=conflict")).rows.length, 2);
  const missing = await get("/rows?status=missing");
  assert.deepEqual(missing.rows.map((r: { ordinal: number }) => r.ordinal), [506, 507, 508]);
  const conflict = await get("/rows/505");
  assert.deepEqual(conflict.position, { sheet: "工作表", row: 1, cell: "F1" });
  assert.equal(conflict.prior_ordinal, 1);
  const siblingRow = await get("/rows/21", sibling.id);
  assert.equal(siblingRow.prior_batch_id, partial.id);
  assert.equal(siblingRow.prior_ordinal, 1);
  const oversized = await get("/rows/507");
  assert.equal(Number(oversized.byte_length), 300 * 1024);
  const bad = await get("/rows/506");
  const response = await fetch(root + "/" + partial.id + "/files/records", {
    headers: { ...headers, range: `bytes=${bad.byte_offset}-${Number(bad.byte_offset) + Number(bad.byte_length) - 1}` }
  });
  assert.equal(response.status, 206);
  assert.equal(await response.text(), '{"invalid":');
  const manifestDownload = await fetch(root + "/" + partial.id + "/files/manifest", { headers });
  assert.equal(await manifestDownload.text(), await readFile(main, "utf8"));
  const originalDownload = await fetch(root + "/" + partial.id + "/files/source", { headers });
  assert.equal(await originalDownload.text(), original);
  assert.equal((await fetch(root + "/" + partial.id + "/files/records")).status, 401);

  await assert.rejects(application.pool.query("SELECT * FROM orth_governance.stream_intake_status"), /permission denied/);
  await assert.rejects(publisher.pool.query("SELECT * FROM orth_governance.stream_intake_row"), /permission denied/);
  assert.equal((await fetch(root + "/" + partial.id, { method: "POST", headers })).status, 405);
  await assert.rejects(worker.pool.query("INSERT INTO orth_catalog.price_record DEFAULT VALUES"), /permission denied/);
  assert.equal((await application.pool.query("SELECT count(*)::int FROM orth_catalog.price_v1")).rows[0].count, 0);
});
