import { createHash } from "node:crypto";
import { resolve } from "node:path";
import express from "express";
import type { Pool, PoolClient } from "pg";
import { attachmentPath, saveAttachment, sha256 } from "./attachments.ts";
import { extractHistory, extractPdf, NhsaParseError } from "./nhsa-extract.ts";
import { mapColumns, mappingForRelease, nhsaMappings, normalizeSearch, rowProjection } from "./nhsa-mapping.ts";
import type { NhsaColumn, NhsaKind, NhsaLocation, NhsaStatus, ProductEvidence, SourceRow } from "./nhsa-mapping.ts";

const types = Object.keys(nhsaMappings);
const validId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const maxFileBytes = 32 * 1024 * 1024;
const size = 20;
const batchTable = "orth_governance.nhsa_batch";
const recordTable = "orth_governance.nhsa_record";
const readbackTable = "orth_governance.nhsa_checksum_readback";
const reviewTable = "orth_governance.nhsa_checksum_review";

export const nhsaRequestLimit = "44mb";

export interface NhsaBatch {
  id: string;
  kind: NhsaKind;
  version: string;
  title: string;
  publisher: string;
  noticeUrl: string;
  originalUrl: string;
  fileName: string;
  sha256: string;
  md5: string;
  expectedMd5: string | null;
  readbacks: { id: string; operator: string; at: string; bytes: number; md5: string; sha256: string }[];
  checksumReview: {
    disposition: "archive_only" | "official_correction"; reason: string; operator: string; at: string;
  } | null;
  officialCorrection: boolean;
  mapping: string;
  status: "preview" | "confirmed" | "failed";
  total: number;
  failed: number;
  error: string | null;
  columns: NhsaColumn[];
  unknownColumns: string[];
}

export interface NhsaListRow {
  id: string;
  batchId: string;
  version: string;
  code: string | null;
  name: string | null;
  company: string | null;
  category: string | null;
  model: string;
  status: NhsaStatus;
  checksumPending: boolean;
  issues: string[];
}

export interface NhsaRecordPage {
  rows: NhsaListRow[];
  next: string | null;
  total: number;
}

export interface NhsaFacet { category: string; count: number }

export interface NhsaRecord extends NhsaListRow {
  batch: NhsaBatch;
  location: NhsaLocation;
  target: string;
  fields: (NhsaColumn & { value: string | null; cell: string })[];
}

const batchColumns = `id, kind, version, title, publisher, notice_url AS "noticeUrl",
  original_url AS "originalUrl", file_name AS "fileName", sha256, md5, expected_md5 AS "expectedMd5",
  mapping, status, total, failed, error, columns,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('id', r.id::text, 'operator', r.operator_name,
    'at', r.read_at, 'bytes', r.byte_size, 'md5', r.md5, 'sha256', r.sha256) ORDER BY r.id)
    FROM ${readbackTable} r WHERE r.batch_id=${batchTable}.id), '[]') AS readbacks,
  (SELECT jsonb_build_object('disposition', v.disposition, 'reason', v.reason, 'operator', v.operator_name, 'at', v.reviewed_at)
    FROM ${reviewTable} v WHERE v.batch_id=${batchTable}.id) AS "checksumReview",
  EXISTS (SELECT 1 FROM orth_governance.nhsa_notice_correction_v1 c WHERE c.id=${batchTable}.id) AS "officialCorrection"`;

function viewBatch(batch: NhsaBatch) {
  return { ...batch, unknownColumns: batch.columns.filter((column) => !column.target)
    .map(({ heading, position }) => heading || `未命名列 ${position}`) };
}

function mustBeKind(value: unknown): NhsaKind {
  if (typeof value === "string" && types.includes(value)) return value as NhsaKind;
  throw new RequestError(400, "请选择医保 20 位汇总或 27 位历史品规");
}

class RequestError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function readMetadata(body: Record<string, unknown> | undefined) {
  const input = body ?? {};
  const text = (name: string, label: string, max: number) => {
    const value = input[name];
    if (typeof value !== "string" || !value.trim() || value.length > max || /[\x00-\x1f\x7f]/.test(value)) {
      throw new RequestError(400, `请输入有效的${label}`);
    }
    return value.trim();
  };
  const url = (name: string, label: string) => {
    const value = text(name, label, 2048);
    const parsed = URL.parse(value);
    if (!parsed || !["https:", "http:"].includes(parsed.protocol) || parsed.username || parsed.password) {
      throw new RequestError(400, `请输入有效的${label}`);
    }
    return parsed.href;
  };
  const kind = mustBeKind(input.kind);
  const release = mappingForRelease(kind, text("version", "批次版本", 10));
  if (!release) throw new RequestError(400, "此批次版本无匹配的来源字段规则，请使用支持的发布日期");
  const { version, mapping } = release;
  const title = text("title", "信源名称", 160);
  const publisher = text("publisher", "发布机构", 160);
  const noticeUrl = url("noticeUrl", "公告链接");
  const originalUrl = url("originalUrl", "官方原件链接");
  const fileName = text("fileName", "原件文件名", 220);
  const format = mapping.format;
  if (!fileName.toLowerCase().endsWith("." + format) || /[\\/]/.test(fileName)) {
    throw new RequestError(400, `该来源须上传 ${format.toUpperCase()} 文件`);
  }
  const suppliedMd5 = input.expectedMd5;
  const expectedMd5 = typeof suppliedMd5 === "string" && suppliedMd5.trim() ? suppliedMd5.trim().toLowerCase() : null;
  if ((suppliedMd5 !== undefined && typeof suppliedMd5 !== "string") || (expectedMd5 && !/^[a-f0-9]{32}$/.test(expectedMd5))) {
    throw new RequestError(400, "公告 MD5 应为 32 位十六进制文本");
  }
  return { kind, version, title, publisher, noticeUrl, originalUrl, fileName, expectedMd5, bytes: readBytes(input.bytes), format, mapping };
}

function readBytes(value: unknown) {
  if (typeof value !== "string" || value.length > Math.ceil(maxFileBytes / 3) * 4) {
    throw new RequestError(400, "请选择不超过 32 MiB 的原件");
  }
  const bytes = Buffer.from(value, "base64");
  if (!bytes.length || bytes.length > maxFileBytes || bytes.toString("base64") !== value) {
    throw new RequestError(400, "原件编码无效或超过 32 MiB");
  }
  return bytes;
}

const receivedMd5 = (bytes: Buffer) => createHash("md5").update(bytes).digest("hex");
const summaryChecksumPending = (batch: NhsaBatch) => batch.kind === "summary" && batch.expectedMd5 !== batch.md5;

async function transaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function preflight(pool: Pool, dataDir: string, operator: string, input: ReturnType<typeof readMetadata>) {
  const { kind, version, title, publisher, noticeUrl, originalUrl, fileName, expectedMd5, bytes, format, mapping } = input;
  const digest = sha256(bytes);
  const md5 = receivedMd5(bytes);
  const match = [kind, noticeUrl, version, digest];
  const checksumIssue = expectedMd5 && expectedMd5 !== md5
    ? "公告 MD5 与实收文件不一致，候选待核"
    : kind === "summary" && !expectedMd5 ? "未登记公告 MD5，候选待核" : null;
  return transaction(pool, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", ["nhsa:upload:" + JSON.stringify(match)]);
    const result = await client.query<NhsaBatch>(`SELECT ${batchColumns} FROM ${batchTable}
      WHERE kind = $1 AND notice_url = $2 AND version = $3 AND sha256 = $4`, match);
    const existing = result.rows[0];
    if (existing && (existing.expectedMd5 !== expectedMd5 || existing.originalUrl !== originalUrl ||
      existing.title !== title || existing.publisher !== publisher)) {
      throw new RequestError(409, "同版同件已登记其他信源信息、原件链接或公告 MD5，请查阅已登记批次");
    }
    await saveAttachment(dataDir, digest, bytes, format);
    if (existing && existing.status !== "failed") return viewBatch(existing);

    const batch = existing ?? (await client.query<NhsaBatch>(`INSERT INTO ${batchTable}
      (kind, notice_url, version, sha256, title, publisher, original_url, file_name, md5, expected_md5, mapping, operator_name, status)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'preview') RETURNING ${batchColumns}`,
      [...match, title, publisher, originalUrl, fileName, md5, expectedMd5, mapping.revision, operator])).rows[0];
    if (!existing && summaryChecksumPending(batch)) {
      await addReadback(client, batch.id, operator, bytes.length, md5, digest);
    }

    await client.query("SAVEPOINT extracted_rows");
    let columns: NhsaColumn[] = [];
    let total = 0;
    let failed = 0;
    let error: string | null = null;
    let staged: (ReturnType<typeof rowProjection> & { ordinal: number })[] = [];
    const flush = async () => {
      if (!staged.length) return;
      await client.query(`INSERT INTO ${recordTable}
        (batch_id, ordinal, code, alternate_code, category, name, company, model, status, issues, search_text, location, raw, product_evidence, association_fields)
        SELECT $1, r.* FROM jsonb_to_recordset($2::jsonb) AS r
        (ordinal integer, code text, alternate_code text, category text, name text, company text, model text,
         status text, issues jsonb, search_text text, location jsonb, raw jsonb, product_evidence jsonb, association_fields jsonb)`,
      [batch.id, JSON.stringify(staged)]);
      staged = [];
    };
    const selectColumns = (headings: { title: string; position: string }[]) => {
      columns = mapColumns(mapping, headings);
      if (!mapping.requiredColumns.every((target) => columns.some((column) => column.target === target))) {
        throw new NhsaParseError("缺少适用于此来源和粒度的必需表头，请检查编码、分类与名称字段");
      }
    };
    const append = async (row: SourceRow) => {
      const record = rowProjection(mapping, columns, row, checksumIssue);
      staged.push({ ordinal: ++total, ...record });
      if (record.status === "failed") failed++;
      if (staged.length >= 500) await flush();
    };
    try {
      if (kind === "history") {
        const workbook = await extractHistory(bytes);
        selectColumns(workbook.headings);
        for (const row of workbook.rows as Iterable<SourceRow>) await append(row);
      } else {
        let firstHeadings: string[] | undefined;
        for await (const pdf of extractPdf(attachmentPath(dataDir, digest, format))) {
          if (!firstHeadings) {
            if (!pdf.headings) throw new NhsaParseError("无法识别 PDF 首页的 20 位汇总表头");
            firstHeadings = pdf.headings.map((heading) => heading ?? "");
            selectColumns(firstHeadings.map((heading, index) => ({ title: heading, position: `列 ${index + 1}` })));
          }
          const expectedHeadings = firstHeadings;
          if (!pdf.headings || !pdf.headings.every((heading, index) => (heading ?? "") === expectedHeadings[index])) {
            await append({ location: { page: pdf.page, row: 1 }, raw: [], issues: ["本页表头与批次映射不同，请回看 PDF 原件"] });
            continue;
          }
          if (!pdf.rows.length) {
            await append({ location: { page: pdf.page, row: 1 }, raw: [], issues: ["本页未识别到记录，请回看 PDF 原件"] });
          }
          for (const row of pdf.rows) await append(row);
        }
      }
      if (!total) throw new NhsaParseError("原件没有可预检的记录");
      await flush();
    } catch (cause) {
      if (!(cause instanceof NhsaParseError)) throw cause;
      await client.query("ROLLBACK TO SAVEPOINT extracted_rows");
      error = cause.message;
      total = 0;
      failed = 0;
    }
    await client.query("RELEASE SAVEPOINT extracted_rows");
    const stored = await client.query<NhsaBatch>(`UPDATE ${batchTable}
      SET columns=$2, total=$3, failed=$4, error=$5, status=$6, mapping=$7 WHERE id=$1 RETURNING ${batchColumns}`,
    [batch.id, JSON.stringify(columns), total, failed, error, error ? "failed" : "preview", mapping.revision]);
    return viewBatch(stored.rows[0]);
  });
}

async function lockBatch(client: PoolClient, id: string) {
  const locked = await client.query(`SELECT id FROM ${batchTable} WHERE id=$1 FOR UPDATE`, [id]);
  if (!locked.rowCount) throw new RequestError(404, "采集批次不存在");
  const { rows } = await client.query<NhsaBatch>(`SELECT ${batchColumns} FROM ${batchTable} WHERE id=$1`, [id]);
  return rows[0];
}

async function addReadback(client: PoolClient, id: string, operator: string, size: number, md5: string, digest: string) {
  await client.query(`INSERT INTO ${readbackTable} (batch_id, operator_name, byte_size, md5, sha256)
    VALUES ($1,$2,$3,$4,$5)`, [id, operator, size, md5, digest]);
}

async function readback(pool: Pool, id: string, operator: string, bytes: Buffer) {
  if (!bytes.subarray(0, 1024).includes("%PDF-")) throw new RequestError(400, "原件回读须提供 PDF 文件");
  const md5 = receivedMd5(bytes);
  const digest = sha256(bytes);
  return transaction(pool, async (client) => {
    const batch = await lockBatch(client, id);
    if (!summaryChecksumPending(batch)) throw new RequestError(409, "该批次没有待核的月报校验差异");
    await addReadback(client, id, operator, bytes.length, md5, digest);
    const { rows } = await client.query<NhsaBatch>(`SELECT ${batchColumns} FROM ${batchTable} WHERE id=$1`, [id]);
    return viewBatch(rows[0]);
  });
}

async function confirm(pool: Pool, id: string, operator: string, input: Record<string, unknown> | undefined) {
  return transaction(pool, async (client) => {
    // Serialize confirmation order through commit so later imports cannot enter an older cursor snapshot.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('nhsa:confirm', 0))");
    const batch = await lockBatch(client, id);
    if (batch.status === "failed") throw new RequestError(409, "预检失败，原件已留档。修正后重新预检");
    if (batch.status === "confirmed") return viewBatch(batch);
    if (summaryChecksumPending(batch)) {
      const disposition = input?.checksumDisposition;
      let reason: string;
      if (disposition === "official_correction" && batch.officialCorrection) {
        reason = "已登记的公告更正校验值与实收 MD5 一致";
      } else if (disposition === "archive_only") {
        if (batch.readbacks.length < 2) throw new RequestError(409, "请先登记两次原件回读");
        reason = typeof input?.reason === "string" ? input.reason.trim() : "";
        if (!reason || reason.length > 1000 || reason.includes("\0")) {
          throw new RequestError(400, "请填写 1 至 1000 字的留档复核理由");
        }
      } else {
        throw new RequestError(409, "月报校验待核，请登记已核公告更正或明确复核处置");
      }
      await client.query(`INSERT INTO ${reviewTable} (batch_id, disposition, reason, operator_name)
        VALUES ($1,$2,$3,$4)`, [id, disposition, reason, operator]);
    }
    const confirmed = await client.query<NhsaBatch>(`UPDATE ${batchTable}
      SET status='confirmed', confirmation_order=nextval('orth_governance.nhsa_confirmation_order'),
      confirmed_by=$2, confirmed_at=now() WHERE id=$1 RETURNING ${batchColumns}`, [id, operator]);
    return viewBatch(confirmed.rows[0]);
  });
}

function cleanQuery(query: Record<string, unknown>, name: string, max: number) {
  const value = query[name];
  if (value === undefined) return "";
  if (typeof value !== "string" || value.length > max || value.includes("\0")) throw new RequestError(400, "查询条件无效");
  return value.trim();
}

function uuid(value: string) {
  if (!validId.test(value)) throw new RequestError(404, "记录不存在");
  return value;
}

const rowColumns = `r.batch_id::text || '.' || r.ordinal AS id, r.batch_id AS "batchId", b.version,
  r.code, r.name, r.company, r.category, r.model, r.status, r.issues,
  CASE WHEN b.expected_md5 IS NULL THEN b.kind='summary'
       ELSE b.expected_md5<>b.md5 END AS "checksumPending"`;

type cursorState = [string, string, string, number, number];
type listQuery = ReturnType<typeof listRequest>;
function listRequest(query: Record<string, unknown>) {
  const kind = mustBeKind(query.kind);
  const preview = cleanQuery(query, "preview", 36);
  const batch = cleanQuery(query, "batch", 36);
  const source = cleanQuery(query, "source", 2048);
  const code = cleanQuery(query, "code", 40);
  const category = cleanQuery(query, "category", 200);
  const terms = cleanQuery(query, "q", 120).split(/\s+/u).map(normalizeSearch).filter(Boolean);
  const after = cleanQuery(query, "after", 256);
  if (preview) uuid(preview);
  if (batch) uuid(batch);
  const fingerprint = sha256(JSON.stringify([kind, preview, batch, source, code, category, terms])).slice(0, 20);
  let cursor: cursorState | undefined;
  if (after) {
    try {
      const value = JSON.parse(Buffer.from(after, "base64url").toString("utf8"));
      if (!Array.isArray(value) || value.length !== 5 || value[0] !== fingerprint ||
        ![value[1], value[2]].every((order) => typeof order === "string" && /^\d{1,18}$/.test(order)) ||
        !Number.isSafeInteger(value[3]) || value[3] < 1 || value[3] > 2_147_483_647 ||
        !Number.isSafeInteger(value[4]) || value[4] < 0 || value[4] > 2_147_483_647) throw new Error();
      cursor = value as cursorState;
    } catch {
      throw new RequestError(400, "游标已失效，请重新查询");
    }
  }
  return { kind, preview, batch, source, code, category, terms, fingerprint, cursor };
}

async function scope(pool: Pool, { kind, preview, batch, source, cursor }: listQuery) {
  const values: unknown[] = [];
  const put = (value: unknown) => "$" + values.push(value);
  const filters = [`b.kind=${put(kind)}`];
  let snapshot = cursor?.[1] ?? "0";
  if (preview) {
    filters.push(`b.id=${put(preview)}`, "b.status IN ('preview','confirmed')");
  } else {
    if (!cursor) {
      const result = await pool.query<{ last: string }>(`SELECT COALESCE(max(confirmation_order), 0) AS last
        FROM ${batchTable} WHERE kind=$1`, [kind]);
      snapshot = result.rows[0].last;
    }
    filters.push("b.status='confirmed'", `b.confirmation_order<=${put(snapshot)}`);
  }
  if (batch) filters.push(`b.id=${put(batch)}`);
  if (source) filters.push(`b.notice_url=${put(source)}`);
  return { values, filters, put, snapshot };
}

async function records(pool: Pool, query: listQuery): Promise<NhsaRecordPage> {
  const { preview, code, category, terms, fingerprint, cursor } = query;
  const { values, filters, put, snapshot } = await scope(pool, query);
  if (code) {
    const arg = put(code);
    filters.push(`(r.code=${arg} OR r.alternate_code=${arg})`);
  }
  if (category) filters.push(`r.category=${put(category)}`);
  for (const term of terms) filters.push(`strpos(r.search_text, ${put(term)}) > 0`);
  const joined = `FROM ${batchTable} b JOIN ${recordTable} r ON r.batch_id=b.id WHERE ${filters.join(" AND ")}`;
  const firstCount = cursor ? null : await pool.query<{ total: number }>(`SELECT count(*)::integer AS total ${joined}`, values);
  const total = cursor?.[4] ?? firstCount!.rows[0].total;
  const order = preview ? "0::bigint" : "b.confirmation_order";
  const pageFilter = cursor
    ? ` AND (${order}<${put(cursor[2])} OR (${order}=$${values.length} AND r.ordinal>${put(cursor[3])}))` : "";
  const result = await pool.query<NhsaListRow & { confirmationOrder: string; ordinal: number }>(
    `SELECT ${rowColumns}, ${order} AS "confirmationOrder", r.ordinal ${joined}${pageFilter}
     ORDER BY "confirmationOrder" DESC, r.ordinal LIMIT ${size + 1}`, values);
  const last = result.rows[size - 1];
  const next = result.rows.length > size
    ? Buffer.from(JSON.stringify([fingerprint, snapshot, last.confirmationOrder, last.ordinal, total])).toString("base64url")
    : null;
  return { rows: result.rows.slice(0, size).map(({ confirmationOrder: _order, ordinal: _ordinal, ...row }) => row), total, next };
}

async function facets(pool: Pool, query: listQuery): Promise<NhsaFacet[]> {
  const { values, filters } = await scope(pool, query);
  const { rows } = await pool.query<NhsaFacet>(
    `SELECT r.category, count(*)::integer AS count FROM ${batchTable} b
      JOIN ${recordTable} r ON r.batch_id=b.id
      WHERE ${filters.join(" AND ")} AND r.category IS NOT NULL GROUP BY r.category ORDER BY count DESC, r.category`,
    values);
  return rows;
}

async function detail(pool: Pool, id: string): Promise<NhsaRecord> {
  const [batchId, ordinal, extra] = id.split(".");
  if (extra !== undefined || !ordinal || !/^\d{1,7}$/.test(ordinal)) throw new RequestError(404, "记录不存在");
  const { rows } = await pool.query<NhsaListRow & {
    location: NhsaLocation; raw: (string | null)[]; productEvidence: ProductEvidence | null; batch: NhsaBatch;
  }>(`SELECT ${rowColumns}, r.location, r.raw, r.product_evidence AS "productEvidence",
      (SELECT row_to_json(batch_json) FROM (SELECT ${batchColumns} FROM ${batchTable} WHERE id=b.id) batch_json) AS batch
    FROM ${recordTable} r JOIN ${batchTable} b ON r.batch_id=b.id WHERE r.batch_id=$1 AND ordinal=$2`, [uuid(batchId), ordinal]);
  if (!rows[0]) throw new RequestError(404, "记录不存在");
  const { raw, productEvidence, batch, ...row } = rows[0];
  const fields = batch.columns.map((column, index) => ({
    ...column, value: raw[index] ?? null,
    cell: row.location.sheet ? column.position + row.location.row : column.position
  }));
  if (productEvidence) {
    for (const { heading, value, cell, target } of [
      { heading: "申报企业", value: productEvidence.applicant, cell: productEvidence.applicantCell, target: "applicant" },
      { heading: "医疗器械注册人", value: productEvidence.registrant, cell: productEvidence.registrantCell, target: "registrant" }
    ]) {
      if (cell) fields.push({ heading, value, cell: `产品表 · ${cell}`, target, position: cell, label: heading,
        placement: "治理核验 · 同附件部件编号" });
    }
  }
  return { ...row, batch: viewBatch(batch), target: nhsaMappings[batch.kind].target, fields };
}

export function createNhsaRouter(pool: Pool, dataDir: string, operator: string) {
  const router = express.Router();
  router.get("/", (_req, res) => { res.sendStatus(204); });
  router.get("/batches", async (req, res) => {
    const kind = mustBeKind(req.query.kind);
    const { rows } = await pool.query<NhsaBatch>(
      `SELECT ${batchColumns} FROM ${batchTable} WHERE kind=$1 ORDER BY registered_at DESC, id`, [kind]);
    res.json(rows.map(viewBatch));
  });
  router.get("/batches/:id", async (req, res) => {
    const { rows } = await pool.query<NhsaBatch>(`SELECT ${batchColumns} FROM ${batchTable} WHERE id=$1`, [uuid(req.params.id)]);
    if (!rows[0]) throw new RequestError(404, "采集批次不存在");
    res.json(viewBatch(rows[0]));
  });
  router.get("/batches/:id/original", async (req, res, next) => {
    const { rows } = await pool.query<NhsaBatch>(`SELECT ${batchColumns} FROM ${batchTable} WHERE id=$1`, [uuid(req.params.id)]);
    if (!rows[0]) throw new RequestError(404, "采集批次不存在");
    const { kind, sha256, fileName } = rows[0];
    res.download(attachmentPath(".", sha256, nhsaMappings[kind].format), fileName, { root: resolve(dataDir) }, (error) => {
      if (error) next(error);
    });
  });
  router.get("/records", async (req, res) => { res.json(await records(pool, listRequest(req.query))); });
  router.get("/facets", async (req, res) => { res.json(await facets(pool, listRequest(req.query))); });
  router.get("/records/:id", async (req, res) => { res.json(await detail(pool, req.params.id)); });
  router.post("/preflight", express.json({ limit: nhsaRequestLimit, inflate: false }), async (req, res) => {
    res.json(await preflight(pool, dataDir, operator, readMetadata(req.body)));
  });
  router.post("/batches/:id/readback", express.json({ limit: nhsaRequestLimit, inflate: false }), async (req, res) => {
    res.json(await readback(pool, uuid(req.params.id), operator, readBytes(req.body?.bytes)));
  });
  router.post("/batches/:id/confirm", express.json({ limit: "8kb", inflate: false }), async (req, res) => {
    res.json(await confirm(pool, uuid(req.params.id), operator, req.body));
  });
  const errors: express.ErrorRequestHandler = (error, _req, res, next) => {
    if (error instanceof RequestError) res.status(error.status).json({ error: error.message });
    else next(error);
  };
  router.use(errors);
  return router;
}
