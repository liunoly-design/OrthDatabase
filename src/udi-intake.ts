import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, mkdtemp, rename, rm, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import express from "express";
import type { ErrorRequestHandler, Request } from "express";
import type { Pool } from "pg";
import type { UdiSourcePublication, UdiSourceReceipt } from "../contracts/udi-source-v1.d.ts";
import type { WebNmpaRecord } from "../contracts/catalog-web-v1.d.ts";
import { attachmentPath, saveAttachment, sha256 } from "./attachments.ts";
import { deviceKeyPattern, mapUdiDevice, udiBusinessFields, udiMapping } from "./udi-mapping.ts";
import type { UdiPreflight } from "./udi-mapping.ts";
import { verifyNestedUdiPackage, verifyUdiPackage } from "./udi-package.ts";
import type { UdiPackageSelection } from "./udi-package.ts";
import { createUdiProductionRouter } from "./udi-source-api.ts";
import { archiveByteLimit, officialUdiArchiveUrl, udiLocation } from "./udi-source-archive.ts";

const batches = "orth_governance.udi_batch";
const records = "orth_governance.udi_record";
const confirmations = "orth_governance.udi_confirmation";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const digestPattern = /^[a-f0-9]{64}$/;
const pageSize = 20;
const maxJsonBytes = 16 * 1024 * 1024;
const batchFields = `id, kind, version, original_url AS "originalUrl", file_name AS "fileName",
  sha256, archive_sha256 AS "archiveSha256", archive_md5 AS "archiveMd5", mapping, total, failed, error`;

export interface UdiBatch {
  id: string;
  kind: "detail" | "package";
  version: string;
  originalUrl: string;
  fileName: string;
  sha256: string;
  archiveSha256: string | null;
  archiveMd5: string | null;
  mapping: string;
  total: number;
  failed: number;
  error: string | null;
}

export interface UdiRow {
  id: string;
  batchId: string;
  di: string | null;
  name: string | null;
  company: string | null;
  specification: string | null;
  category: string | null;
  version: string | null;
  status: "failed" | "pending" | "published";
  issues: string[];
  systemId: string | null;
}

export interface UdiRecord extends UdiRow {
  batch: UdiBatch;
  raw: unknown;
  business: WebNmpaRecord | null;
  location: string;
  reviewNote: string | null;
  reviewer: string | null;
}

export interface UdiPage {
  rows: UdiRow[];
  total: number;
  next: string | null;
}

class UdiRequestError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function requireUuid(value: string) {
  if (!uuid.test(value)) throw new UdiRequestError(404, "采集批次不存在");
  return value;
}

function recordKey(id: string) {
  const [batch, row, extra] = id.split(".");
  if (!/^\d{1,6}$/.test(row ?? "") || Number(row) < 1 || extra !== undefined) {
    throw new UdiRequestError(404, "原始记录不存在");
  }
  return [requireUuid(batch), Number(row)] as const;
}

function inputText(input: Record<string, unknown>, name: string, max: number, required = false) {
  const value = input?.[name];
  if (value === undefined && !required) return "";
  if (typeof value !== "string" || value.length > max || /[\x00-\x1f\x7f]/.test(value) ||
      (required && !value.trim())) {
    throw new UdiRequestError(400, `字段 ${name} 无效`);
  }
  return value.trim();
}

function originalUrl(value: string, kind: UdiBatch["kind"]) {
  const url = URL.parse(value);
  if (!url || url.protocol !== "https:" || url.port || url.username || url.password || url.hash ||
      !["udi.nmpa.gov.cn", "udid.nmpa.gov.cn"].includes(url.hostname)) {
    throw new UdiRequestError(400, "请输入国家药监局 HTTPS 原件链接");
  }
  const deviceKey = url.searchParams.get("deviceRecordKey");
  if (kind === "detail" && (url.pathname !== "/showDetailCX.html" || !deviceKey ||
      !deviceKeyPattern.test(deviceKey) || [...url.searchParams].length !== 1)) {
    throw new UdiRequestError(400, "公开详情链接须包含唯一的登记版本主键");
  }
  if (kind === "package" && !officialUdiArchiveUrl(value)) {
    throw new UdiRequestError(400, "请输入药监局下载公告中的 ZIP 原件链接");
  }
  return { url: url.href, deviceKey };
}

function readIntake(body: Record<string, unknown>) {
  const kind = body?.kind;
  if (kind !== "detail" && kind !== "package") throw new UdiRequestError(400, "请选择公开详情或官方包");
  const source = originalUrl(inputText(body, "originalUrl", 2048, true), kind);
  const fileName = inputText(body, "fileName", 220, true);
  if (!/^[^/\\]+\.json$/i.test(fileName)) throw new UdiRequestError(400, "请选择 JSON 文件");
  const payload = inputText(body, "bytes", Math.ceil(maxJsonBytes / 3) * 4, true);
  const bytes = Buffer.from(payload, "base64");
  if (!bytes.length || bytes.length > maxJsonBytes || bytes.toString("base64") !== payload) {
    throw new UdiRequestError(400, "原件编码无效或超过 16 MiB");
  }
  return { kind, ...source, fileName, bytes } as const;
}

type PackageMetadata = {
  release: string;
  archiveSha: string;
  expectedMd5: string;
  nested: { member: string; sha256: string } | null;
  rows: unknown[];
};

function packageMetadata(body: unknown): PackageMetadata {
  const manifest = body as Record<string, unknown> | null;
  const archiveSha = manifest?.archiveSha256;
  const expectedMd5 = manifest?.advertisedMd5;
  const release = manifest?.release;
  if (manifest?.format !== "nmpa-udi-package/1" || typeof release !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(release) ||
      typeof archiveSha !== "string" || !digestPattern.test(archiveSha) || typeof expectedMd5 !== "string" ||
      !/^[a-f0-9]{32}$/.test(expectedMd5) || !Array.isArray(manifest?.records) ||
      !manifest.records.length || manifest.records.length > 10_000) {
    throw new UdiRequestError(400, "官方包清单须含版本、原件指纹、公告 MD5 及 1 至 10000 条原始记录");
  }
  const member = manifest.nestedArchive;
  const nestedSha = manifest.nestedSha256;
  if ((member !== undefined || nestedSha !== undefined) &&
      (typeof member !== "string" || !/^UDID_DAY_UPDATE_[0-9]{8}\.zip$/.test(member) ||
        typeof nestedSha !== "string" || !digestPattern.test(nestedSha))) {
    throw new UdiRequestError(400, "日包路径或内容指纹无效");
  }
  const nested = typeof member === "string" && typeof nestedSha === "string" ? { member, sha256: nestedSha } : null;
  return { release, archiveSha, expectedMd5, nested, rows: manifest.records };
}

async function checkArchive(dataDir: string, { archiveSha, expectedMd5 }: PackageMetadata) {
  const file = attachmentPath(dataDir, archiveSha, "zip");
  let bytes;
  try { bytes = await stat(file); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    throw new UdiRequestError(409, "请先上传同一 SHA-256 的官方 ZIP 原件");
  }
  if (!bytes.isFile()) throw new UdiRequestError(409, "官方 ZIP 原件不可用");
  const md5 = createHash("md5");
  const sha = createHash("sha256");
  for await (const chunk of createReadStream(file)) {
    md5.update(chunk);
    sha.update(chunk);
  }
  if (md5.digest("hex") !== expectedMd5 || sha.digest("hex") !== archiveSha) {
    throw new UdiRequestError(409, "官方 ZIP 与公告 MD5 或本地 SHA-256 不一致");
  }
  return file;
}

async function storeArchive(req: Request, dataDir: string, digest: string) {
  if (!digestPattern.test(digest)) throw new UdiRequestError(400, "ZIP 文件指纹无效");
  if (!req.is("application/zip")) throw new UdiRequestError(415, "请选择 ZIP 原件");
  const file = attachmentPath(dataDir, digest, "zip");
  await mkdir(dataDir, { recursive: true });
  const directory = await mkdtemp(join(dataDir, ".udi-upload-"));
  const temporary = join(directory, "source.zip");
  let total = 0;
  let signature = Buffer.alloc(0);
  const hash = createHash("sha256");
  const monitor = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      total += chunk.length;
      if (signature.length < 4) signature = Buffer.concat([signature, chunk.subarray(0, 4 - signature.length)]);
      if (total <= archiveByteLimit) {
        hash.update(chunk);
        done(null, chunk);
      } else {
        // Drain the request so the proxy can return a useful 413.
        done();
      }
    }
  });
  try {
    await pipeline(req, monitor, createWriteStream(temporary));
    if (total > archiveByteLimit) throw new UdiRequestError(413, "ZIP 原件超过 400 MiB");
    if (signature.toString("hex") !== "504b0304" || hash.digest("hex") !== digest) {
      throw new UdiRequestError(409, "ZIP 原件格式或文件指纹不匹配");
    }
    await rename(temporary, file);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function packageSelection(manifest: PackageMetadata): UdiPackageSelection[] {
  const seen = new Set<string>();
  return manifest.rows.map(value => {
    const row = value as { member?: unknown; ordinal?: unknown; device?: unknown } | null;
    const member = row?.member;
    const ordinal = row?.ordinal;
    if (typeof member !== "string" || !/^[A-Za-z0-9_.-]{1,220}\.xml$/i.test(member) ||
        typeof ordinal !== "number" || !Number.isSafeInteger(ordinal) || ordinal < 1) {
      throw new UdiRequestError(400, "官方包条目缺少 XML 成员文件或 device 序号");
    }
    const key = member + ":" + ordinal;
    if (seen.has(key)) throw new UdiRequestError(400, "官方包条目包含重复的原件位置");
    seen.add(key);
    return { member, ordinal, device: row?.device ?? null };
  });
}

async function preflight(pool: Pool, dataDir: string, operator: string, body: Record<string, unknown>) {
  const { kind, url, deviceKey, fileName, bytes } = readIntake(body);
  const digest = sha256(bytes);
  const data = await pool.connect();
  try {
    await data.query("BEGIN");
    await data.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [JSON.stringify(["udi", kind, url, digest])]);
    const existing = await data.query<UdiBatch>(`SELECT ${batchFields} FROM ${batches}
      WHERE kind=$1 AND original_url=$2 AND sha256=$3`, [kind, url, digest]);
    if (existing.rows[0]) {
      await data.query("COMMIT");
      return existing.rows[0];
    }
    let input: unknown;
    let error: string | null = null;
    try {
      const decoded = new TextDecoder("utf8", { fatal: true }).decode(bytes);
      // PostgreSQL JSONB cannot hold U+0000 or unpaired UTF-16 surrogates.
      input = JSON.parse(decoded);
      const invalidJsonText = /[\u0000\uD800-\uDFFF]/u;
      JSON.stringify(input, (key, value) => {
        if (invalidJsonText.test(key) || (typeof value === "string" && invalidJsonText.test(value))) throw new Error();
        return value;
      });
    } catch {
      error = "无法解析原件 JSON，请检查 UTF-8、文本字符和 JSON 格式";
    }
    if (error && kind === "package") throw new UdiRequestError(400, error);
    const manifest = kind === "package" ? packageMetadata(input) : null;
    let rows: UdiPreflight[] = [];
    if (manifest) {
      const file = await checkArchive(dataDir, manifest);
      const selection = packageSelection(manifest);
      const matched = manifest.nested
        ? await verifyNestedUdiPackage(file, manifest.nested, selection).catch(() => false)
        : await verifyUdiPackage(file, selection).catch(() => false);
      if (!matched) {
        throw new UdiRequestError(409, "清单的设备字段、成员文件或序号与 ZIP 原件不一致");
      }
      rows = selection.map(({ member, ordinal, device }) => {
        const location = udiLocation(member, ordinal, manifest.nested?.member);
        return mapUdiDevice(device, location, { url, title: "国家药监局 UDI 数据发布包", location });
      });
    } else if (!error && deviceKey) {
      rows = [mapUdiDevice(input, "药监公示详情 · 产品标识 JSON", {
        url, title: "国家药监局 UDI 数据库 · 产品详情", location: ""
      }, deviceKey)];
    }
    const version = manifest?.release ?? rows[0]?.business?.version ?? "—";
    const failed = rows.filter(row => row.issues.length).length;
    await saveAttachment(dataDir, digest, bytes, "json");
    const batch = (await data.query<UdiBatch>(`INSERT INTO ${batches}
      (kind,version,original_url,file_name,sha256,archive_sha256,archive_md5,mapping,operator_name,total,failed,error)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING ${batchFields}`,
    [kind, version, url, fileName, digest, manifest?.archiveSha ?? null, manifest?.expectedMd5 ?? null,
      udiMapping, operator, rows.length, failed, error])).rows[0];
    for (let offset = 0; offset < rows.length; offset += 500) {
      const group = rows.slice(offset, offset + 500).map((row, index) => ({
        ...row, raw: row.raw ?? {}, ordinal: offset + index + 1
      }));
      await data.query(`INSERT INTO ${records} (batch_id, ordinal, location, raw, business, issues, version_order, correction_order)
        SELECT $1, r.ordinal, r.location, r.raw, r.business, r.issues, r."versionOrder", r."correctionOrder"
        FROM jsonb_to_recordset($2::jsonb) AS r (ordinal integer, location text, raw jsonb, business jsonb,
          issues jsonb, "versionOrder" integer, "correctionOrder" integer)`, [batch.id, JSON.stringify(group)]);
    }
    await data.query("COMMIT");
    return batch;
  } catch (error) {
    await data.query("ROLLBACK");
    throw error;
  } finally { data.release(); }
}

const rowFields = `r.batch_id::text || '.' || r.ordinal AS id, r.batch_id AS "batchId",
  r.business->>'di' AS di, r.business->>'product_name' AS name, r.business->>'registrant' AS company,
  r.business->>'model_specification' AS specification, r.business->>'nmpa_classification_code' AS category,
  r.business->>'version' AS version, r.issues, p.system_id AS "systemId",
  CASE WHEN p.system_id IS NOT NULL THEN 'published' WHEN r.issues = '[]' THEN 'pending' ELSE 'failed' END AS status`;

async function readBatch(pool: Pool, id: string) {
  const { rows: [batch] } = await pool.query<UdiBatch>(`SELECT ${batchFields} FROM ${batches} WHERE id=$1`, [requireUuid(id)]);
  if (!batch) throw new UdiRequestError(404, "采集批次不存在");
  return batch;
}

function batchScope(query: Request["query"]) {
  const batch = inputText(query, "batch", 36);
  const type = inputText(query, "kind", 15);
  const source = inputText(query, "source", 2048);
  const version = inputText(query, "version", 40);
  if (batch) requireUuid(batch);
  if (type && type !== "detail" && type !== "package") throw new UdiRequestError(400, "批次类型无效");
  return [batch || null, type || null, source || null, version || null];
}

const scopeSql = `($1::uuid IS NULL OR b.id=$1) AND ($2::text IS NULL OR b.kind=$2)
  AND ($3::text IS NULL OR b.original_url=$3) AND ($4::text IS NULL OR b.version=$4)`;

async function listRecords(pool: Pool, query: Request["query"]): Promise<UdiPage> {
  const filters = batchScope(query);
  const di = inputText(query, "di", 100);
  const category = inputText(query, "category", 100);
  const recordVersion = inputText(query, "recordVersion", 30);
  const terms = inputText(query, "q", 200).normalize("NFKC").toLowerCase().split(/\s+/u).filter(Boolean);
  const after = inputText(query, "after", 300);
  const args = [...filters, di || null, category || null, recordVersion || null, terms];
  const fingerprint = sha256(JSON.stringify(args)).slice(0, 20);
  let cursor: readonly [string, number] | [null, null] = [null, null];
  if (after) {
    const prefix = fingerprint + ".";
    if (!after.startsWith(prefix)) throw new UdiRequestError(400, "游标已失效，请重新查询");
    cursor = recordKey(after.slice(prefix.length));
  }
  const where = `FROM ${batches} b JOIN ${records} r ON r.batch_id=b.id
    WHERE ${scopeSql}
      AND ($5::text IS NULL OR r.business->>'di'=$5 OR r.business->'packages' @> jsonb_build_array(jsonb_build_object('di',$5)))
      AND ($6::text IS NULL OR r.business->>'nmpa_classification_code'=$6)
      AND ($7::text IS NULL OR r.business->>'version'=$7)
      AND NOT EXISTS (SELECT 1 FROM unnest($8::text[]) term WHERE strpos(lower(normalize(concat_ws(' ',
        r.business->>'di', r.business->>'product_name', r.business->>'trade_name', r.business->>'registrant',
        r.business->>'model_specification', r.business->>'registration', r.business->>'manufacturer_reference'), NFKC)), term)=0)`;
  const { rows: [count] } = await pool.query<{ total: number }>(`SELECT count(*)::integer AS total ${where}`, args);
  const { rows } = await pool.query<UdiRow>(`WITH eligible AS (
      SELECT r.batch_id, r.ordinal, b.registered_at ${where}
      AND ($9::uuid IS NULL OR (b.registered_at,b.id,-r.ordinal) <
        ((SELECT registered_at FROM ${batches} WHERE id=$9), $9, -$10::integer))
      ORDER BY b.registered_at DESC,b.id DESC,r.ordinal LIMIT ${pageSize + 1}
    )
    SELECT ${rowFields} FROM eligible e JOIN ${records} r USING(batch_id,ordinal)
    LEFT JOIN ${confirmations} p USING(batch_id,ordinal) ORDER BY e.registered_at DESC,e.batch_id DESC,e.ordinal`,
  [...args, ...cursor]);
  const visible = rows.slice(0, pageSize);
  return { rows: visible, total: count.total, next: rows.length > pageSize ? fingerprint + "." + visible.at(-1)!.id : null };
}

async function readRecord(pool: Pool, id: string): Promise<UdiRecord> {
  const key = recordKey(id);
  const { rows: [row] } = await pool.query<Omit<UdiRecord, "batch">>(`SELECT ${rowFields}, r.location, r.raw, r.business,
    p.note AS "reviewNote", p.reviewer FROM ${records} r LEFT JOIN ${confirmations} p USING(batch_id,ordinal)
    WHERE r.batch_id=$1 AND r.ordinal=$2`, [...key]);
  if (!row) throw new UdiRequestError(404, "原始记录不存在");
  return { ...row, raw: udiBusinessFields(row.raw), batch: await readBatch(pool, key[0]) };
}

function sampleReleaseInput(body: Record<string, unknown> | undefined) {
  const batch = body?.batch_id;
  const baseline = body?.base_release_id;
  if (body?.scope !== "sample" || typeof batch !== "string" || !uuid.test(batch) ||
      (baseline !== null && (typeof baseline !== "string" || !uuid.test(baseline)))) {
    throw new UdiRequestError(400, "请选择样例作用域、导入批次和前一来源版本");
  }
  return [batch, baseline] as const;
}

export function createUdiRouter(pool: Pool, publisher: Pool, dataDir: string, operator: string) {
  const router = express.Router();
  router.get("/", (_req, res) => { res.sendStatus(204); });
  router.get("/batches", async (_req, res) => {
    const { rows } = await pool.query<UdiBatch>(`SELECT ${batchFields} FROM ${batches} ORDER BY registered_at DESC,id DESC LIMIT 200`);
    res.json(rows);
  });
  router.get("/batches/:id", async (req, res) => { res.json(await readBatch(pool, req.params.id)); });
  router.get("/batches/:id/:format", async (req, res, next) => {
    const batch = await readBatch(pool, req.params.id);
    const archive = req.params.format === "archive";
    if (req.params.format !== "original" && !archive) throw new UdiRequestError(404, "原件不存在");
    if (archive && !batch.archiveSha256) throw new UdiRequestError(404, "官方 ZIP 原件不存在");
    const file = archive ? attachmentPath(".", batch.archiveSha256!, "zip") : attachmentPath(".", batch.sha256, "json");
    res.download(file, archive ? `药监UDI-${batch.version}.zip` : batch.fileName,
      { root: resolve(dataDir) }, error => { if (error) next(error); });
  });
  router.put("/originals/:digest", async (req, res) => {
    await storeArchive(req, dataDir, req.params.digest);
    res.sendStatus(204);
  });
  router.get("/records", async (req, res) => { res.json(await listRecords(pool, req.query)); });
  router.get("/facets", async (req, res) => {
    const { rows } = await pool.query(`SELECT r.business->>'nmpa_classification_code' AS category, count(*)::integer AS count
      FROM ${batches} b JOIN ${records} r ON r.batch_id=b.id WHERE ${scopeSql}
      AND r.business->>'nmpa_classification_code' IS NOT NULL GROUP BY category ORDER BY count DESC, category`, batchScope(req.query));
    res.json(rows);
  });
  router.get("/records/:id", async (req, res) => { res.json(await readRecord(pool, req.params.id)); });
  router.post("/preflight", express.json({ limit: "22mb" }), async (req, res) => {
    res.json(await preflight(pool, dataDir, operator, req.body));
  });
  router.use("/source-releases", createUdiProductionRouter(pool, publisher, dataDir, operator));
  router.post("/source-releases/preview", express.json({ limit: "8kb" }), async (req, res) => {
    const { rows: [{ receipt }] } = await pool.query<{ receipt: UdiSourceReceipt | null }>(
      "SELECT orth_catalog.udi_source_receipt($1,$2) AS receipt", [...sampleReleaseInput(req.body)]);
    if (!receipt) throw new UdiRequestError(404, "未找到官方包批次或来源版本");
    res.json(receipt);
  });
  router.post("/source-releases", express.json({ limit: "8kb" }), async (req, res) => {
    const inputs = sampleReleaseInput(req.body);
    const note = inputText(req.body, "note", 500, true);
    if (req.body?.evidence_checked !== true) throw new UdiRequestError(400, "请先核对样例批次回执");
    const { rows: [{ release }] } = await publisher.query<{ release: UdiSourcePublication | null }>(
      "SELECT orth_catalog.publish_udi_source_sample($1,$2,$3,$4) AS release", [...inputs, operator, note]);
    if (!release) throw new UdiRequestError(409, "批次有异常、原件证据冲突或基线已经切换");
    res.json(release);
  });
  router.post("/records/:id/confirm", express.json({ limit: "8kb" }), async (req, res) => {
    const note = inputText(req.body, "note", 500, true);
    const version = inputText(req.body, "version", 50, true);
    if (req.body?.evidenceChecked !== true) throw new UdiRequestError(400, "请核对药监公开详情后确认");
    const key = recordKey(req.params.id);
    const { rows: [{ systemId }] } = await publisher.query<{ systemId: string | null }>(
      `SELECT orth_catalog.publish_udi($1,$2,$3,$4,$5) AS "systemId"`, [...key, version, operator, note]);
    if (!systemId) throw new UdiRequestError(409, "须有符合版本的独立公开详情，预检失败、版本过期或事实冲突时无法发布");
    res.json({ systemId });
  });
  const handleError: ErrorRequestHandler = (error, _req, res, next) => {
    if (error instanceof UdiRequestError && !res.headersSent) res.status(error.status).json({ error: error.message });
    else next(error);
  };
  router.use(handleError);
  return router;
}
