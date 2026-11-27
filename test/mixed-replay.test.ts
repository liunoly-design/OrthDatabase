import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { createGovernanceApi } from "../src/governance-api.ts";
import { createOperationsWeb } from "../src/operations-web.ts";
import { seedWebCatalog } from "./catalog-web-fixture.ts";
import { testDatabase } from "./postgres.ts";

const exec = promisify(execFile);

test("Worker 原件重放可并发重试，运营逐行对账保留未知字段、校验失败和缺落点", async t => {
  const db = await testDatabase(t);
  await db.migrate();
  const worker = await db.login("orth_worker");
  const governance = await db.login("orth_governance");
  const publisher = await db.login("orth_publisher");
  const application = await db.login("orth_application");
  const dir = await mkdtemp(join(tmpdir(), "orth-mixed-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = Buffer.from("orth mixed test fixture");
  const digest = createHash("sha256").update(file).digest("hex");
  const otherSource = "u".repeat(64);
  const files = [{ key: "pdf", name: "source.pdf", sha256: digest, version: "20261120",
    url: "https://example.test/pdf", advertisedMd5: "0".repeat(32) },
  { key: otherSource, name: "source.html", sha256: digest, version: "1", url: "https://example.test/other" }];
  const row = { source: "pdf", group: "nhsa", code: "C0344011071414501884", location: "第 8 页 · 第 4 条",
    fields: [["耗材代码", "C0344011071414501884"], ["未识别原列", "001"]] };
  const rows = [row, { ...row, location: "第 8 页 · 第 5 条" },
    { source: otherSource, group: "file", code: "", location: "第 1 段", fields: [["原值", "001"]] }];
  const manifest = join(dir, "manifest.json");
  for (const { name } of files) await writeFile(join(dir, name), file);
  await writeFile(manifest, JSON.stringify({ files, rows }));
  const run = () => exec(process.execPath, ["src/start-catalog-worker.ts", "--mixed-replay", manifest, dir], {
    env: { ...process.env, ORTH_WORKER_DATABASE_URL: worker.url, ORTH_DATA_DIR: join(dir, "archive") }
  }).then(({ stdout }) => JSON.parse(stdout));
  await db.owner.query(`CREATE FUNCTION orth_governance.reject_test_row() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.ordinal = 3 THEN RAISE EXCEPTION 'fixture failure'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER reject_test_row BEFORE INSERT ON orth_governance.mixed_replay_row
    FOR EACH ROW EXECUTE FUNCTION orth_governance.reject_test_row();`);
  await assert.rejects(run(), /fixture failure/);
  assert.equal((await db.owner.query("SELECT FROM orth_governance.mixed_replay")).rowCount, 0);
  await db.owner.query("DROP TRIGGER reject_test_row ON orth_governance.mixed_replay_row");
  const runs = await Promise.all([run(), run()]);
  assert.equal(runs[0].id, runs[1].id);
  assert.deepEqual(runs.map(run => run.replayed).sort(), [false, true]);
  const api = createGovernanceApi({ pool: governance.pool, publisherPool: publisher.pool,
    dataDir: join(dir, "archive"), operator: { user: "test", password: "fixture" } }).listen(0, "127.0.0.1");
  t.after(() => api.close());
  await new Promise<void>(resolve => api.on("listening", resolve));
  const apiAddress = api.address();
  assert.ok(apiAddress && typeof apiAddress === "object");
  const web = createOperationsWeb(new URL(`http://127.0.0.1:${apiAddress.port}/api/governance/v1/`))
    .listen(0, "127.0.0.1");
  t.after(() => web.close());
  await new Promise<void>(resolve => web.on("listening", resolve));
  const address = web.address();
  assert.ok(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}/ops/replay`;
  const headers = { authorization: "Basic " + Buffer.from("test:fixture").toString("base64") };
  assert.equal((await fetch(base)).status, 401);
  assert.equal((await fetch(base, { headers })).status, 200);
  const batch = `${base}/data/batches/${runs[0].id}`;
  const get = async (path = "") => {
    const response = await fetch(batch + path, { headers });
    assert.equal(response.status, 200);
    return response.json();
  };
  assert.deepEqual((await get()).counts, [
    { group: "file", original: 1, recognized: 0, duplicate: 0, candidate: 0, blocked: 1, published: 0 },
    { group: "nhsa", original: 2, recognized: 2, duplicate: 1, candidate: 0, blocked: 2, published: 0 }
  ]);
  const list = await get("/rows?group=nhsa&code=" + row.code);
  assert.equal(list.rows.length, 2);
  assert.ok(!("fields" in list.rows[0]));
  const detail = await get("/rows/1");
  assert.deepEqual(detail.fields, row.fields);
  assert.equal(detail.source.checksum, "mismatch");
  assert.match(detail.reason, /MD5/);
  assert.equal(detail.customer_path, null);
  assert.match((await get("/rows/3")).reason, /落点/);
  const original = await fetch(batch + "/originals/pdf", { headers });
  assert.equal(original.headers.get("content-type"), "application/octet-stream");
  assert.deepEqual(Buffer.from(await original.arrayBuffer()), file);
  const longKeyOriginal = await fetch(batch + "/originals/" + otherSource, { headers });
  assert.equal(longKeyOriginal.status, 200);
  assert.deepEqual(Buffer.from(await longKeyOriginal.arrayBuffer()), file);
  await assert.rejects(application.pool.query("SELECT * FROM orth_governance.mixed_replay_row"), /permission denied/);

  // An isolated, verified receipt can progress from candidate to the formal current projection.
  const summary = { ...row, location: "PDF 第 8 页 · 第 4 条" };
  const summaryFile = { ...files[0], advertisedMd5: createHash("md5").update(file).digest("hex") };
  await writeFile(manifest, JSON.stringify({ files: [summaryFile], rows: [summary] }));
  const { id: verifiedBatch } = await run();
  const batchRow = `${base}/data/batches/${verifiedBatch}/rows/1`;
  const status = async () => (await fetch(batchRow, { headers })).json();
  assert.equal((await status()).status, "blocked");
  await seedWebCatalog(db.owner);
  const { rows: [receipt] } = await db.owner.query<{ id: string }>(`
    INSERT INTO orth_governance.nhsa_batch (kind,version,title,publisher,notice_url,original_url,file_name,sha256,md5,expected_md5,
      mapping,status,confirmation_order,confirmed_by,confirmed_at,operator_name)
    VALUES ('summary','20261120','隔离资料','测试','https://example.test/notice',$1,'source.pdf',$2,$3,$3,'isolation',
      'confirmed',nextval('orth_governance.nhsa_confirmation_order'),'test',now(),'test') RETURNING id
  `, [summaryFile.url, digest, summaryFile.advertisedMd5]);
  await db.owner.query(`
    INSERT INTO orth_governance.nhsa_record (batch_id,ordinal,code,status,issues,search_text,location,raw)
    VALUES ($1,1,$2,'classification','[]','', '{"page":8,"row":4}', '[]')
  `, [receipt.id, row.code]);
  assert.equal((await status()).status, "candidate");
  await db.owner.query(`
    INSERT INTO orth_catalog.catalog_field_release
      (namespace,value,field,source_revision,source_key,rule_version,original_value,business_value,evidence,published_by)
    SELECT namespace,value,'classification',md5(snapshot::text),$1,'fixture','{}',
      jsonb_build_object('aggregate_code',$2::text,'category_code',left($2,7),'path','测试分类','generic_name','测试',
        'generic_code',NULL,'version','20261120','source','{}'::jsonb), '{}','test'
    FROM orth_catalog.catalog_fact WHERE kind = 'product_spec'
      AND value = '7d1c8d5a-da96-11e9-953f-fa163e0a8baf'
  `, [receipt.id + ".1", row.code]);
  const released = await status();
  assert.equal(released.status, "published");
  assert.equal(released.customer_path,
    "/catalog/archive/product_spec/gh-hd2024-1/7d1c8d5a-da96-11e9-953f-fa163e0a8baf?tab=insurance");
  assert.equal((await get("/rows/1")).status, "blocked");
});
