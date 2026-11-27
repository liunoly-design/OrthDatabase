import { createHash } from "node:crypto";
import express from "express";
import type { Pool, PoolClient } from "pg";
import { utils, write } from "xlsx";
import type { WebInsuranceClassification } from "../contracts/catalog-web-v1.d.ts";
import type { WorkbookEvidence } from "../contracts/price-v1.d.ts";
import { normalizeSearch } from "./nhsa-mapping.ts";


const targetView = "orth_catalog.catalog_field_target_v1";
const currentView = "orth_catalog.catalog_field_current_v1";
const pageSize = 20;
const productId = /^hc_[a-f0-9]{32}$/;
const batchId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const recordId = new RegExp(batchId.source.slice(0, -1) + "\\.([1-9]\\d{0,6})$");
const placement = "耗材查询 · 品规列；产品档案 · 规格";
const classificationRule = "nhsa-classification-match/1";
const specificationRule = {
  version: "specification-display/1",
  label: "毫米、厘米与数字之间保留一个空格；全角括号转半角，清理括号内部与重复空格"
};

type Database = Pool | PoolClient;
type Field = "specification" | "classification";
type Product = {
  id: string; namespace: string; value: string; name: string; model: string | null;
  original: string | null; raw: string | null;
};
type Target = Product & {
  sourceVersion: string | null; sourceRevision: string; candidate: string | null; evidence: WorkbookEvidence;
};
type Publication<T> = { id: string; sourceKey: string; ruleVersion: string; value: T; publishedAt: string; publishedBy: string };
export type SpecificationDetail = Product & {
  candidate: string | null; current: string | null; rule: typeof specificationRule; placement: string;
  state: "blocked" | "unchanged" | "pending" | "published";
  sourceVersion: string | null; evidence: WorkbookEvidence; revision: string; published: Publication<string> | null;
};
type SummaryCandidate = WebInsuranceClassification & {
  id: string; status: "pending" | "failed" | "verified";
  company: string | null; issues: string[];
  batch: string; checksum: { expected: string | null; received: string; sha256: string };
  location: { page?: number; row: number };
};
export type ClassificationMatch = Product & {
  registry: WebInsuranceClassification | null; registryCode: string | null;
  published: Publication<WebInsuranceClassification> | null; revision: string;
  selected: (SummaryCandidate & { blockReason: string | null }) | null;
  registryBlockReason: string | null;
};
export type ProductPage = { items: Product[]; next: string | null };
export type SummaryPage = { items: SummaryCandidate[]; next: string | null };

class GovernanceError extends Error {
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
  readonly status: number;
}

function optionalText(value: unknown, max: number) {
  if (value === undefined || value === "") return "";
  if (typeof value !== "string" || value.length > max || /[\x00-\x1f\x7f]/.test(value)) {
    throw new GovernanceError(400, "查询参数无效");
  }
  return value.trim();
}

function required(value: unknown, pattern: RegExp) {
  if (typeof value !== "string" || !pattern.test(value)) throw new GovernanceError(400, "记录标识无效");
  return value;
}

function revision(target: Target, published: Publication<unknown> | null) {
  return createHash("sha256").update(JSON.stringify([target.sourceRevision, target.raw, published?.id ?? null])).digest("hex");
}

const productColumns = `id, namespace, value, name, model, original_display AS original, raw_specification AS raw`;

async function productPage(pool: Pool, query: string, after: string): Promise<ProductPage> {
  const { rows } = await pool.query<Product>(`SELECT ${productColumns} FROM ${targetView}
    WHERE id > $1 AND ($2 = '' OR strpos(lower(concat_ws(' ', id, name, model, original_display)), lower($2)) > 0
      OR (snapshot->'identifiers') @> jsonb_build_array(jsonb_build_object('value', $2)))
    ORDER BY id LIMIT ${pageSize + 1}`, [after, query]);
  return { items: rows.slice(0, pageSize), next: rows.length > pageSize ? rows[pageSize - 1].id : null };
}

async function target(db: Database, id: string): Promise<Target> {
  const { rows: [row] } = await db.query<Target>(`SELECT ${productColumns},
    source_version AS "sourceVersion", source_revision AS "sourceRevision", candidate, evidence
    FROM ${targetView} WHERE id = $1`, [required(id, productId)]);
  if (!row) throw new GovernanceError(404, "此品规尚无正式目录记录");
  return row;
}

async function current<T>(db: Database, item: Target, field: Field): Promise<Publication<T> | null> {
  const { rows: [row] } = await db.query<Publication<T>>(`SELECT id::text, source_key AS "sourceKey",
    rule_version AS "ruleVersion", business_value AS value, published_at AS "publishedAt", published_by AS "publishedBy"
    FROM ${currentView} WHERE (namespace, value, source_revision, field) = ($1,$2,$3,$4)`,
    [item.namespace, item.value, item.sourceRevision, field]);
  return row ?? null;
}

function operatorProduct({ id, namespace, value, name, model, original, raw }: Product): Product {
  return { id, namespace, value, name, model, original, raw };
}

function specification(item: Target, published: Publication<string> | null): SpecificationDetail {
  const { candidate } = item;
  const state = candidate === null ? "blocked" : published?.ruleVersion === specificationRule.version ? "published" :
    candidate === item.original ? "unchanged" : "pending";
  return {
    ...operatorProduct(item), candidate, current: published?.value ?? item.original, state, placement,
    rule: specificationRule, sourceVersion: item.sourceVersion, evidence: item.evidence,
    revision: revision(item, published), published
  };
}

type SummaryRow = {
  id: string; code: string; version: string; title: string; notice: string; path: string | null; generic_code: string | null;
  name: string | null; company: string | null; issues: string[]; rowStatus: string; batchStatus: string;
  batch: string; checksum: SummaryCandidate["checksum"]; location: SummaryCandidate["location"]; officialChecksum: boolean;
};

const summaryRows = `SELECT * FROM orth_catalog.catalog_field_summary_v1 WHERE batch = $1`;

function summaryCandidate(row: SummaryRow): SummaryCandidate {
  const { id, code, name, company, issues, batch, checksum, version, location, officialChecksum } = row;
  const status = row.rowStatus === "failed" ? "failed" :
    officialChecksum && row.rowStatus === "classification" && row.batchStatus === "confirmed" ? "verified" : "pending";
  return {
    id, aggregate_code: code, category_code: code.slice(0, 7), path: row.path ?? "", generic_name: name ?? "",
    generic_code: row.generic_code, version, company, batch, checksum, location, status,
    issues: officialChecksum ? issues : [...issues, "实收文件未匹配此来源版本的独立公告校验值"],
    source: { url: row.notice, title: row.title, location: "批次 " + version + " · 20 位汇总" }
  };
}

async function summaryPage(db: Database, batch: string, query: string, after: string): Promise<SummaryPage> {
  const exact = /^C\d{19}$/i.test(query) ? query.toUpperCase() : null;
  const { rows } = await db.query<SummaryRow>(`${summaryRows} AND ordinal > $2
    AND (CASE WHEN $3::text IS NOT NULL THEN code = $3 ELSE $4 = '' OR strpos(search_text, $4) > 0 END)
    ORDER BY ordinal LIMIT ${pageSize + 1}`, [required(batch, batchId), after ? required(after, /^[1-9]\d{0,6}$/) : "0",
    exact, normalizeSearch(query)]);
  return {
    items: rows.slice(0, pageSize).map(summaryCandidate),
    next: rows.length > pageSize ? rows[pageSize - 1].id.split(".")[1] : null
  };
}

async function summaryRecord(db: Database, id: string) {
  const [batch, ordinal] = required(id, recordId).split(".");
  const { rows: [row] } = await db.query<SummaryRow>(`${summaryRows} AND ordinal = $2`, [batch, ordinal]);
  if (!row) throw new GovernanceError(404, "此 20 位医保汇总记录不存在");
  return summaryCandidate(row);
}

function classificationConflict(prior: WebInsuranceClassification | undefined, candidate: WebInsuranceClassification) {
  if (prior && (candidate.version < prior.version ||
    (candidate.version === prior.version && prior.generic_code && prior.generic_code !== candidate.generic_code))) {
    return "此来源会覆盖较新的分类版本或与已核通用名编号冲突";
  }
  return null;
}

async function classification(db: Database, item: Target, published: Publication<WebInsuranceClassification> | null,
  selectedId: string): Promise<ClassificationMatch> {
  const { rows: [registry] } = await db.query<{ code: string; business: WebInsuranceClassification }>(`
    SELECT code, business FROM orth_catalog.catalog_field_registry_v1 WHERE id = $1
    ORDER BY business->>'version' DESC, code LIMIT 1`, [item.id]);
  const candidate = selectedId ? await summaryRecord(db, selectedId) : null;
  let blockReason: string | null = null;
  if (candidate && candidate.status !== "verified") {
    blockReason = "批次或原行待核，不能发布分类";
  } else if (candidate) {
    const { rowCount } = await db.query(`SELECT 1 FROM orth_catalog.catalog_field_match_v1
      WHERE (target_id, source_key) = ($1, $2)`, [item.id, candidate.id]);
    blockReason = rowCount ? classificationConflict(published?.value, candidate) :
      "缺少同版本、同汇总编码、同企业及同分类内容的正式品规证据";
  }
  const selected = candidate && { ...candidate, blockReason };
  return { ...operatorProduct(item), registry: registry?.business ?? null, registryCode: registry?.code ?? null, selected,
    published, revision: revision(item, published),
    registryBlockReason: registry ? classificationConflict(published?.value, registry.business) : null };
}

type Decision = { source: string; sourceKey: string; ruleVersion: string };

function specificationDecision(item: Target, detail: SpecificationDetail): Decision {
  if (detail.candidate === null) throw new GovernanceError(409, "缺少可治理的原始规格，已保留当前值");
  if (detail.state === "unchanged") throw new GovernanceError(409, "规格已符合当前规则，无需发布");
  return { source: item.sourceRevision, sourceKey: item.sourceRevision, ruleVersion: detail.rule.version };
}

function classificationDecision(match: ClassificationMatch, source: string): Decision {
  const blocked = source === "registry" ? match.registryBlockReason : match.selected?.blockReason;
  if (blocked) throw new GovernanceError(409, blocked);
  const candidate = source === "registry" ? match.registry : match.selected;
  if (!candidate) throw new GovernanceError(409, "此品规缺少正式医保分类证据");
  return {
    source, sourceKey: source === "registry" ? `registry:${candidate.version}:${match.registryCode}` : source,
    ruleVersion: classificationRule
  };
}

async function publish<T>(pool: Pool, id: string, field: Field, operator: string, expected: string,
  decide: (db: PoolClient, item: Target, previous: Publication<T> | null) => Promise<Decision>) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`catalog-field:${field}:${id}`]);
    const item = await target(db, id);
    const previous = await current<T>(db, item, field);
    const decision = await decide(db, item, previous);
    const same = previous?.sourceKey === decision.sourceKey && previous.ruleVersion === decision.ruleVersion;
    if (!same && expected !== revision(item, previous)) throw new GovernanceError(409, "品规或发布版本已变化，请刷新后复核");
    if (!same) {
      const { rows: [result] } = await db.query<{ published: boolean }>(`
        SELECT orth_catalog.publish_catalog_field($1,$2,$3,$4,$5,$6) AS published`,
        [item.namespace, item.value, field, item.sourceRevision, decision.source, operator]);
      if (!result.published) throw new GovernanceError(409, "品规证据已变化，或该发布已被后续版本替代");
    }
    const published = same ? previous : await current<T>(db, item, field);
    await db.query("COMMIT");
    return published;
  } catch (error) {
    await db.query("ROLLBACK");
    if (error instanceof GovernanceError) throw error;
    console.error(error);
    throw new GovernanceError(500, "发布写入失败，已保留上一版");
  } finally {
    db.release();
  }
}

function exportSpecification(res: express.Response, detail: SpecificationDetail, original: boolean) {
  const value = original ? detail.raw : detail.current;
  const rows = [
    ["系统唯一 ID", "品规名称", "规格", "口径", "来源版本", "原件位置", "规则版本", "状态"],
    [detail.id, detail.name, value, original ? "原始" : "治理", detail.sourceVersion,
      `${detail.evidence.sheet_name} · N${detail.evidence.row_number}`,
      original ? null : detail.published?.ruleVersion ?? null,
      original ? (value === null ? "原件缺值" : "原件") : (detail.published ? "已发布" : "当前正式值")]
  ];
  // Explicit text cells keep leading zeros and preserve a formula-looking literal without executing it.
  const workbook = utils.book_new();
  utils.book_append_sheet(workbook, utils.aoa_to_sheet(rows), "品规字段");
  const mode = original ? "original" : "governed";
  res.type("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
    .attachment(`${detail.id}-${mode}.xlsx`).send(write(workbook, { type: "buffer", bookType: "xlsx" }));
}

export function createCatalogFieldRouter(pool: Pool, publisher: Pool, operator: string) {
  const router = express.Router();
  router.get("/", (_req, res) => { res.sendStatus(204); });
  router.get("/products", async (req, res) => {
    const after = optionalText(req.query.after, 35);
    if (after) required(after, productId);
    res.json(await productPage(pool, optionalText(req.query.q, 200), after));
  });
  router.get("/summaries", async (req, res) => {
    res.json(await summaryPage(pool, required(req.query.batch, batchId), optionalText(req.query.q, 200),
      optionalText(req.query.after, 7)));
  });
  router.get("/matches/:id", async (req, res) => {
    const item = await target(pool, req.params.id);
    res.json(await classification(pool, item, await current(pool, item, "classification"), optionalText(req.query.source, 45)));
  });
  router.get("/specifications/:id{/:mode}", async (req, res) => {
    const item = await target(pool, req.params.id);
    const detail = specification(item, await current(pool, item, "specification"));
    if (req.params.mode === undefined) res.json(detail);
    else if (["original", "governed"].includes(req.params.mode)) exportSpecification(res, detail, req.params.mode === "original");
    else throw new GovernanceError(404, "导出口径不存在");
  });
  router.post("/specifications/:id/publish", express.json({ limit: "4kb" }), async (req, res) => {
    const expected = required(req.body?.revision, /^[a-f0-9]{64}$/);
    res.json(await publish<string>(publisher, req.params.id, "specification", operator, expected,
      async (_db, item, previous) => specificationDecision(item, specification(item, previous))));
  });
  router.post("/matches/:id/publish", express.json({ limit: "4kb" }), async (req, res) => {
    const expected = required(req.body?.revision, /^[a-f0-9]{64}$/);
    const source = req.body?.source === "registry" ? "registry" : required(req.body?.source, recordId);
    res.json(await publish<WebInsuranceClassification>(publisher, req.params.id, "classification", operator, expected,
      async (db, item, previous) => classificationDecision(await classification(db, item, previous, source === "registry" ? "" : source), source)));
  });
  const errors: express.ErrorRequestHandler = (error, _req, res, next) => {
    if (error instanceof GovernanceError) res.status(error.status).json({ error: error.message });
    else next(error);
  };
  router.use(errors);
  return router;
}
