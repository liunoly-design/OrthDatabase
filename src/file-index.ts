import { createHash, randomUUID } from "node:crypto";
import express from "express";
import type { Pool } from "pg";
import type { FileIndexDetail, FileIndexRun, FileIndexSegment, FileIndexSummary } from "../contracts/policy-analysis-v1.d.ts";
import { collectedIndexVersion, convertCollected, isIndexWorkbook } from "./collected-index-extract.ts";
import { dossierId, sendDossierFile } from "./dossier-file.ts";
import { PolicyConversionError, policyOriginalFormat, validPolicySelector } from "./policy-extract.ts";

const fileLimit = 8 * 1024 * 1024;
const maxBase64 = Math.ceil(fileLimit / 3) * 4;
const listSize = 20;
const runId = /^[1-9]\d{0,17}$/;
const isRunId = (value: unknown): value is string => typeof value === "string" && runId.test(value);
const textField = (value: unknown, limit: number) => typeof value === "string" &&
  value.trim() && value.length <= limit && !/[\u0000-\u001f\u007f\uD800-\uDFFF]/u.test(value) ? value.trim() : null;
const selectorField = (value: unknown, name: string) => typeof value === "string" && value.length <= 120 &&
  validPolicySelector(value.trim()) && (!value.trim() || policyOriginalFormat(name) === "html") ? value.trim() : null;

type Kind = FileIndexSummary["kind"];
type Source = { original_name: string; original_content: Buffer; selector: string; title: string; latest_run: string | null };

const summaries = {
  policy: `
    SELECT v.id, v.sequence, v.metadata->>'title' AS title, v.version_label, v.metadata->>'region' AS source,
      'policy' AS kind, CASE WHEN v.state = 'published' THEN 'public' ELSE 'internal' END AS scope,
      CASE WHEN v.state <> 'published' THEN v.state WHEN latest.id IS NULL THEN 'pending'
           WHEN latest.error IS NULL THEN 'indexed' ELSE 'failed' END AS state,
      latest.algorithm AS index_version, latest.id::text AS latest_run,
      v.original_name, v.original_sha256, v.selector, v.error AS conversion_error, v.converter,
      NULLIF(v.attempt, 0) AS conversion_attempt, v.policy_id, v.metadata->>'source_url' AS source_url,
      v.published_by AS approved_by, v.published_at AS approved_at,
      NULL AS nhsa_kind, NULL AS nhsa_batch_id, NULL AS nhsa_record_ordinal
    FROM orth_governance.policy_version v
    LEFT JOIN LATERAL (
      SELECT id, algorithm, error FROM orth_governance.policy_index_run r WHERE r.version_id = v.id
      ORDER BY r.id DESC LIMIT 1
    ) latest ON true`,
  collected: `
    SELECT f.id, f.sequence, f.title, f.version_label, f.source, 'collected' AS kind, 'internal' AS scope,
      CASE WHEN latest.id IS NULL THEN 'pending' WHEN latest.error IS NULL THEN 'indexed' ELSE 'failed' END AS state,
      latest.algorithm AS index_version, latest.id::text AS latest_run,
      f.original_name, f.original_sha256, COALESCE(latest.selector, f.selector) AS selector,
      NULL AS conversion_error, latest.converter, NULL AS conversion_attempt, NULL AS policy_id, NULL AS source_url,
      f.approved_by, f.approved_at, batch.kind AS nhsa_kind, f.nhsa_batch_id, f.nhsa_record_ordinal
    FROM orth_governance.collected_index_file f
    LEFT JOIN orth_governance.nhsa_batch batch ON batch.id = f.nhsa_batch_id
    LEFT JOIN LATERAL (
      SELECT id, algorithm, error, selector, converter FROM orth_governance.collected_index_run r WHERE r.file_id = f.id
      ORDER BY r.id DESC LIMIT 1
    ) latest ON true`
};

const runTables = {
  policy: {
    table: "orth_governance.policy_index_run",
    foreignKey: "version_id",
    conversion: "f.converter, r.conversion_attempt, f.selector"
  },
  collected: {
    table: "orth_governance.collected_index_run",
    foreignKey: "file_id",
    conversion: "r.converter, NULL AS conversion_attempt, r.selector"
  }
};

async function details(pool: Pool, kind: Kind, id: string, requestedRun?: string, before?: string) {
  const { table, foreignKey, conversion } = runTables[kind];
  const { rows: [record] } = await pool.query<FileIndexDetail & {
    segments: FileIndexSegment[] | null; nhsa_kind: string | null; nhsa_batch_id: string | null; nhsa_record_ordinal: number | null
  }>(`
    WITH file AS (${summaries[kind]}), selected AS (
      SELECT * FROM file WHERE id = $1
    ), runs AS NOT MATERIALIZED (
      SELECT r.id, r.algorithm, r.processed_by, r.processed_at, r.error, ${conversion}
      FROM ${table} r JOIN selected f ON r.${foreignKey} = f.id
    ), chosen AS (
      SELECT * FROM runs WHERE $3::bigint IS NULL AND id = COALESCE($2::bigint, (SELECT latest_run::bigint FROM selected))
    ), recent AS (
      SELECT * FROM runs WHERE ($3::bigint IS NULL OR id < $3) ORDER BY id DESC LIMIT 21
    ), history AS (
      SELECT * FROM recent ORDER BY id DESC LIMIT 20
    )
    SELECT id,title,version_label,source,kind,scope,state,index_version,latest_run,original_name,original_sha256,
      selector,conversion_error,converter,conversion_attempt,policy_id,source_url,approved_by,approved_at,
      nhsa_kind,nhsa_batch_id,nhsa_record_ordinal,
      (SELECT id::text FROM runs WHERE error IS NULL ORDER BY id DESC LIMIT 1) AS active_run,
      COALESCE((SELECT jsonb_agg(to_jsonb(history) || jsonb_build_object('id',history.id::text) ORDER BY history.id DESC)
                FROM history), '[]') AS runs,
      CASE WHEN (SELECT count(*) FROM recent) > 20 THEN (SELECT min(id)::text FROM history) END AS next_run_cursor,
      (SELECT to_jsonb(chosen) || jsonb_build_object('id',chosen.id::text) FROM chosen) AS run,
      ${kind === "policy" ? `(SELECT jsonb_agg(jsonb_build_object('paragraph_id',s.paragraph_id,
        'heading',s.heading,'section_title',s.section_title,'body',s.body,'source_position',s.source_position) ORDER BY s.position)
        FROM orth_governance.policy_index_segment s JOIN chosen c ON s.run_id = c.id)`
        : "(SELECT r.segments FROM orth_governance.collected_index_run r JOIN chosen c ON r.id = c.id)"} AS segments
    FROM selected`, [id, requestedRun ?? null, before ?? null]);
  if (!record || (requestedRun && !record.run)) return null;
  const { segments, nhsa_kind, nhsa_batch_id, nhsa_record_ordinal, ...file } = record;
  const origin_path = nhsa_kind && nhsa_batch_id ? "/ops/nhsa#" + new URLSearchParams({
    view: nhsa_record_ordinal === null ? "batch" : "record", kind: nhsa_kind,
    id: nhsa_record_ordinal === null ? nhsa_batch_id : nhsa_batch_id + "." + nhsa_record_ordinal
  }) : null;
  const original_path = kind === "policy" ? "/ops/policies/data/versions/" + id + "/original"
    : "/ops/file-index/data/collected/" + id + "/original";
  return { ...file, original_path, origin_path, review_path: kind === "policy" ? "/ops/policies?version=" + id : null,
    run: file.run && { ...file.run, segments: segments ?? [] } };
}

function parseCollected(input: Record<string, unknown> | null) {
  if (input?.confirmed !== true || !input.original || typeof input.original !== "object") return null;
  const original = input.original as Record<string, unknown>;
  const title = textField(input.title, 240);
  const source = textField(input.source, 160);
  const version = textField(input.version_label, 80);
  const name = textField(original.name, 180);
  if (!title || !source || !version || !name || /[\\/]/.test(name) ||
      (!policyOriginalFormat(name) && !isIndexWorkbook(name))) return null;
  const batchId = input.nhsa_batch_id ?? null;
  if (batchId !== null && (typeof batchId !== "string" || !dossierId.test(batchId))) return null;
  const ordinal = input.nhsa_record_ordinal ?? null;
  if (ordinal !== null && (!batchId || typeof ordinal !== "number" || !Number.isInteger(ordinal) ||
      ordinal < 1 || ordinal > 9999999)) return null;
  const selector = selectorField(input.selector ?? "", name);
  const encoded = original.content;
  if (selector === null || typeof encoded !== "string" || encoded.length > maxBase64) return null;
  const content = Buffer.from(encoded, "base64");
  if (!content.length || content.length > fileLimit || content.toString("base64") !== encoded) return null;
  return { title, source, version, name, content, selector, batchId, ordinal, sha: createHash("sha256").update(content).digest("hex") };
}

async function processCollected(pool: Pool, id: string, body: { expected_run?: unknown; selector?: unknown }, operator: string) {
  const { expected_run } = body;
  if (expected_run !== null && !isRunId(expected_run)) return 400;
  const { rows: [source] } = await pool.query<Source>(`
    SELECT f.title, f.original_name, f.original_content, COALESCE(r.selector, f.selector) AS selector, r.id::text AS latest_run
      FROM orth_governance.collected_index_file f LEFT JOIN LATERAL (
        SELECT id,selector FROM orth_governance.collected_index_run WHERE file_id = f.id ORDER BY id DESC LIMIT 1
      ) r ON true WHERE f.id = $1`, [id]);
  if (!source) return 404;
  if (source.latest_run !== expected_run) return 409;
  const selector = selectorField(body.selector ?? source.selector, source.original_name);
  if (selector === null) return 400;
  let result: Awaited<ReturnType<typeof convertCollected>> | undefined;
  let failure: string | null = null;
  try {
    result = await convertCollected(source.original_name, source.original_content, selector, source.title);
  } catch (error) {
    if (!(error instanceof PolicyConversionError)) console.error("Collection index conversion failed", error);
    failure = error instanceof PolicyConversionError ? error.message : "处理暂时失败，原件已保留，可重试。";
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT orth_governance.lock_collected_index_file($1)", [id]);
    const { rows: [latest] } = await client.query<{ id: string }>(`
      SELECT r.id::text FROM orth_governance.collected_index_run r WHERE r.file_id = $1 ORDER BY r.id DESC LIMIT 1`, [id]);
    if ((latest?.id ?? null) !== expected_run) {
      await client.query("ROLLBACK");
      return 409;
    }
    const { rows: [run] } = await client.query<Pick<FileIndexRun, "id">>(`
      INSERT INTO orth_governance.collected_index_run(file_id, algorithm, selector, processed_by, converter, segments, error)
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id::text`,
    [id, collectedIndexVersion, selector, operator, result?.converter ?? null,
      result ? JSON.stringify(result.segments) : null, failure]);
    await client.query("COMMIT");
    return run.id;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export function createFileIndexRouter(pool: Pool, operator: string) {
  const router = express.Router();
  const json = express.json({ limit: "12mb" });
  router.get("/", (_req, res) => { res.json({ name: "LLM 文件处理" }); });
  router.param("id", (_req, res, next, id: string) => { if (dossierId.test(id)) next(); else res.sendStatus(404); });
  router.param("kind", (_req, res, next, kind: string) => {
    if (kind === "policy" || kind === "collected") next(); else res.sendStatus(404);
  });
  router.get("/:kind", async (req, res) => {
    const { before, q = "" } = req.query;
    if ((before !== undefined && !isRunId(before)) || typeof q !== "string" || q.length > 200 || q.includes("\0")) {
      res.status(400).json({ error: "invalid_request" });
      return;
    }
    const kind = req.params.kind as Kind;
    const { rows } = await pool.query<FileIndexSummary & { cursor: string }>(`
      WITH files AS (${summaries[kind]})
      SELECT id,title,source,version_label,kind,scope,state,index_version,sequence::text AS cursor
      FROM files WHERE ($1::bigint IS NULL OR sequence < $1)
        AND strpos(lower(concat_ws(' ', title, source, version_label, original_name)), lower($2)) > 0
      ORDER BY sequence DESC LIMIT $3`, [before ?? null, q.trim(), listSize + 1]);
    const page = rows.slice(0, listSize);
    res.json({ items: page.map(({ cursor: _cursor, ...file }) => file),
      next_cursor: rows.length > listSize ? page.at(-1)!.cursor : null });
  });
  router.get("/:kind/:id", async (req, res) => {
    const { run, runs_before: before } = req.query;
    if ((run !== undefined && !isRunId(run)) || (before !== undefined && !isRunId(before)) || (run && before)) {
      res.sendStatus(400);
      return;
    }
    const file = await details(pool, req.params.kind as Kind, req.params.id, run, before);
    if (file) res.json(file); else res.sendStatus(404);
  });
  router.post("/collected", json, async (req, res) => {
    const file = parseCollected(req.body);
    if (!file) {
      res.status(400).json({ error: "invalid_file", message: "请核对授权、来源、版本、格式和文件大小（单件 8 MiB）。" });
      return;
    }
    if (file.batchId) {
      const origin = await pool.query(`
        SELECT 1 FROM orth_governance.nhsa_batch b WHERE b.id = $1 AND b.sha256 = $2
        AND ($3::int IS NULL OR EXISTS (SELECT 1 FROM orth_governance.nhsa_record r WHERE r.batch_id = b.id AND r.ordinal = $3))`,
      [file.batchId, file.sha, file.ordinal]);
      if (!origin.rowCount) {
        res.status(409).json({ error: "source_mismatch", message: "采集档案未匹配，或上传字节与该批次留档原件不一致。" });
        return;
      }
    }
    const { rows: [registered] } = await pool.query<{ id: string }>(`
      INSERT INTO orth_governance.collected_index_file
        (id,title,source,version_label,original_name,original_sha256,original_content,selector,approved_by,nhsa_batch_id,nhsa_record_ordinal)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
      ON CONFLICT (source,version_label,original_sha256,original_name) DO NOTHING RETURNING id`,
    [randomUUID(), file.title, file.source, file.version, file.name, file.sha, file.content, file.selector, operator, file.batchId, file.ordinal]);
    if (!registered) { res.status(409).json({ error: "already_registered" }); return; }
    res.status(201).json(await details(pool, "collected", registered.id));
  });
  router.post("/collected/:id/run", json, async (req, res) => {
    const id = req.params.id;
    const outcome = await processCollected(pool, id, req.body ?? {}, operator);
    if (typeof outcome === "number") res.status(outcome).json({ error: outcome === 409 ? "run_changed" : "invalid_request" });
    else res.json(await details(pool, "collected", id, outcome));
  });
  router.post("/policy/:id/run", json, async (req, res) => {
    const id = req.params.id;
    const { rows: [result] } = await pool.query<{ id: string | null }>(
      "SELECT orth_governance.build_policy_index($1,$2)::text AS id", [id, operator]);
    if (!result.id) { res.status(409).json({ error: "policy_not_published" }); return; }
    res.json(await details(pool, "policy", id, result.id));
  });
  router.get("/collected/:id/original", async (req, res) => {
    const { rows: [file] } = await pool.query<{ name: string; content: Buffer }>(`
      SELECT original_name AS name, original_content AS content FROM orth_governance.collected_index_file WHERE id = $1`,
    [req.params.id]);
    if (file) sendDossierFile(res, { ...file, mime: "application/octet-stream" }); else res.sendStatus(404);
  });
  return router;
}
