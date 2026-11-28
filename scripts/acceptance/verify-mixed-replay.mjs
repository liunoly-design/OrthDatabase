import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Pool } from "pg";

const [manifestPath, batch] = process.argv.slice(2);
assert.match(batch, /^[0-9a-f]{64}$/);
const database = new URL(process.env.DATABASE_URL);
const target = process.env.ORTH_ACCEPTANCE_PROFILE === "issue16-official"
  ? "postgresql://orth16_owner@127.0.0.1:45670/orth16_official" : "postgresql://127.0.0.1:45737/orth37_demo";
assert.equal(database.href, target);
const manifest = JSON.parse(await readFile(manifestPath));
const pool = new Pool({ connectionString: process.env.ORTH_GOVERNANCE_DATABASE_URL });
try {
  const { rows } = await pool.query(`SELECT ordinal, source_key, "group", code, location, fields, version
    FROM orth_governance.mixed_replay_row WHERE batch_id = $1 ORDER BY ordinal`, [batch]);
  assert.equal(rows.length, manifest.rows.length);
  const origins = new Map(manifest.files.map(file => [file.key, file]));
  for (const [index, raw] of manifest.rows.entries()) {
    assert.deepEqual(rows[index], { ordinal: index + 1, source_key: raw.source,
      group: raw.group, code: raw.code, location: raw.location, fields: raw.fields,
      version: raw.version ?? origins.get(raw.source).version });
  }
  const authorization = "Basic " + Buffer.from(process.env.ORTH_OPERATOR_USER + ":" + process.env.ORTH_OPERATOR_PASSWORD).toString("base64");
  const api = process.env.ORTH_OPERATIONS_ORIGIN + "/ops/replay/data/batches/" + batch;
  const response = await fetch(api, { headers: { authorization } });
  assert.ok(response.ok);
  const data = await response.json();
  assert.equal(data.current_27.length, 2);
  for (const group of data.counts) {
    assert.equal(group.original, group.published + group.candidate + group.blocked);
    assert.equal(group.duplicate, 0);
  }
  const first = await fetch(api + "/rows/1", { headers: { authorization } }).then(response => response.json());
  assert.equal(first.source.checksum, "mismatch");
  assert.equal(first.customer_path, null);
  const { rows: customerRows } = await pool.query(`SELECT ordinal, customer_path FROM orth_governance.mixed_replay_status
    WHERE batch_id=$1 AND customer_path IS NOT NULL ORDER BY ordinal`, [batch]);
  for (const row of customerRows) {
    const url = new URL(row.customer_path, process.env.ORTH_APPLICATION_API_ORIGIN);
    const visitor = await fetch(new URL("/api/v1" + url.pathname, url));
    assert.ok(visitor.ok, url.pathname + " " + visitor.status);
    await visitor.body?.cancel();
  }
  const { policies: { hunan } } = JSON.parse(await readFile(".orth-data/demo-originals/published.json"));
  const publicPolicy = process.env.ORTH_APPLICATION_API_ORIGIN + "/api/v1/policies/" + hunan.policy + "/versions/" + hunan.version;
  const files = await fetch(publicPolicy).then(response => response.json());
  const xls = files.attachments.find(file => file.downloadable && file.name.endsWith(".xls"));
  assert.ok(xls);
  const attachment = await fetch(publicPolicy + "/attachments/" + xls.id);
  assert.equal(attachment.status, 200);
  const verifiedAttachment = createHash("sha256").update(new Uint8Array(await attachment.arrayBuffer())).digest("hex");
  assert.equal(verifiedAttachment, "b6af63a9ad50d50b05025319225a000065c1b2ffc05505d49fa9e361a87bd7f5");
  console.log(JSON.stringify({ batch, checked: rows.length, customer_links: customerRows.length, verifiedAttachment,
    current_27: data.current_27.map(({ code }) => code), counts: data.counts }, null, 2));
} finally {
  await pool.end();
}
