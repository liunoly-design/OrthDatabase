import express from "express";
import type { Request } from "express";
import type { Pool } from "pg";
import type { CatalogSpecification } from "../contracts/catalog-v1.d.ts";
import type { WebNhsaRecord, WebNmpaRecord } from "../contracts/catalog-web-v1.d.ts";
import { officialArchiveRecords, officialInsuranceBindings } from "./application/catalog-web-authority.ts";

const pageSize = 20;
const matters = "orth_governance.association_matters_v1";
const catalog = "orth_governance.association_catalog_v1";
const history = "orth_governance.association_history_v1";
const devices = "orth_governance.association_udi_v1";
const events = "orth_governance.code_association_event";
const udiSourceStatus = "orth_governance.udi_source_association_status_v1";
const actions = ["publish", "reject", "close", "reopen", "revoke"] as const;
const statuses = ["pending", "published", "rejected", "closed", "revoked"] as const;
const matterId = /^(?:hc|raw|udi)_[a-f0-9]{32}$/;
const revisionId = /^[a-f0-9]{32}$/;
const collectedId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.\d{1,7}$/;
const role = "医疗器械注册人";

export type AssociationAction = typeof actions[number];
export type AssociationStatus = typeof statuses[number];
export type AssociationDirection = "nhsa" | "udi";

export interface AssociationQueueItem {
  id: string;
  name: string;
  model: string | null;
  specification: string | null;
  code: string | null;
  dis: string[];
  status: AssociationStatus;
  udi_source_status: "published" | "pending" | null;
}

export interface AssociationQueue {
  total: number;
  items: AssociationQueueItem[];
  focus: string | null;
  next: string | null;
}

interface CatalogAnchor {
  id: string;
  namespace: string;
  value: string;
  version: string;
  intake_id: string | null;
  intake_sha: string | null;
  snapshot: CatalogSpecification;
  name: string;
  model: string;
  specification: string;
  component: string | null;
  scope_status: string;
  evidence: CatalogSpecification["evidence"];
  registrant: string | null;
  codes: string[];
  proofs: { di: string; evidence: CatalogSpecification["identifiers"][number]["evidence"];
    packaging: { description: string; quantity: number } | null }[];
}

interface HistoryAnchor {
  id: string;
  record_id: string;
  name: string;
  code: string;
  alternate_code: string | null;
  company: string | null;
  version: string;
  title: string;
  sha256: string;
  original_url: string;
  location: { sheet?: string; row: number };
  fields: Partial<Record<"source_di" | "model" | "specification" | "registration_number" | "characteristic" | "source_component", string>>;
  product: { registrant: string | null; registrantCell: string | null; applicant: string | null; applicantCell: string | null } | null;
  issues: string[];
}

interface DeviceRow {
  id: string;
  record_id: string;
  business: WebNmpaRecord;
  location: string;
  sha256: string;
  kind: "detail" | "package";
  issues: string[];
  approved: boolean;
  revision: string;
}

export interface AssociationSource {
  id: string;
  name: string;
  model: string | null;
  specification: string | null;
  rawSpecification?: string | null;
  scope: string;
  registration: string | null;
  company: string | null;
  role: string | null;
  version: string;
  di: string | null;
  packing: string | null;
  quantity: number | null;
  codes: string[];
  current: WebNhsaRecord | null;
  notes: string[];
  evidence: {
    title: string; url: string; location: string; sha256?: string;
    record?: string; download?: string;
  }[];
}

interface AssociationCheck {
  field: string;
  expected: string | null;
  observed: string | null;
  weight: number;
  state: "equal" | "missing" | "conflict";
}

export interface AssociationCandidate {
  id: string;
  revision: string;
  left: AssociationSource;
  right: AssociationSource;
  score: number;
  eligible: boolean;
  checks: AssociationCheck[];
  blockers: string[];
}

export interface AssociationMatter extends AssociationQueueItem {
  revision: string;
  applicationPath: string | null;
  udi_source_review: {
    scope: "sample" | "production"; release_id: string; record_key: string; record_id: string | null;
    source: WebNmpaRecord["source"] | null; status: "published" | "pending";
    matches: {
      record_key: string; record_id: string; matched_kind: "device" | "package"; source: WebNmpaRecord["source"];
    }[] | null;
  } | null;
  anchor: AssociationSource;
  candidates: AssociationCandidate[];
  events: { action: AssociationAction | "blocked"; note: string; operator: string; date: string; candidate: string | null }[];
}

const normalize = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[\s,，]+/gu, "");
const comparable = (left: string, right: string) => normalize(left) === normalize(right);
const original = (source: CatalogSpecification["evidence"] | CatalogSpecification["identifiers"][number]["evidence"][number]) => ({
  title: source.title, url: source.url,
  location: "sheet_name" in source ? `${source.sheet_name} · 第 ${source.row_number} 行 · ${source.cells.join("、")}`
    : "page" in source ? `第 ${source.page} 页` : source.section,
  sha256: "sha256" in source ? source.sha256 : undefined
});
const sameRow = (c: CatalogAnchor) => c.snapshot.identifiers.find(item =>
  item.scheme === "registration_number" && !item.via_component && item.evidence.some(ref =>
    "sheet_name" in ref && ref.url === c.evidence.url && "sheet_name" in c.evidence &&
    ref.sha256 === c.evidence.sha256 && ref.sheet_name === c.evidence.sheet_name && ref.row_number === c.evidence.row_number));

function historySource(h: HistoryAnchor): AssociationSource {
  const { fields, product } = h;
  return {
    id: h.id, name: h.name, model: fields.model ?? null, specification: fields.specification ?? null,
    scope: ["历史品规", fields.characteristic, fields.source_component].filter(Boolean).join(" · "),
    registration: fields.registration_number ?? null, company: product?.registrant ?? product?.applicant ?? h.company,
    role: product?.registrant ? role : product?.applicant ? "申报企业" : null, version: h.version,
    di: fields.source_di ?? null, packing: null, quantity: null, codes: [h.code, ...(h.alternate_code ? [h.alternate_code] : [])],
    current: null, notes: h.issues,
    evidence: [{ title: h.title, url: h.original_url, location: [
      h.location.sheet, `第 ${h.location.row} 行`, product?.registrantCell ? `产品表 ${product.registrantCell}` : null
    ].filter(Boolean).join(" · "), sha256: h.sha256,
    record: "/ops/nhsa#view=record&kind=history&id=" + h.record_id,
    download: "/ops/nhsa/data/batches/" + h.record_id.split(".")[0] + "/original" }]
  };
}

function catalogSource(c: CatalogAnchor, imported?: HistoryAnchor): AssociationSource {
  const code = officialArchiveRecords(c.snapshot).nhsa[0] ?? null;
  const identifiers = c.proofs ?? [];
  const provedDis = new Set(identifiers.map(item => item.di));
  const proof = provedDis.size === 1 ? identifiers[0] : null;
  const historical = imported && historySource(imported);
  const links: AssociationSource["evidence"] = [original(c.evidence), ...identifiers.flatMap(item => item.evidence.map(original)),
    ...(historical?.evidence ?? []), ...(code ? [code.source] : [])];
  return {
    id: c.id, name: c.name, model: c.model, specification: c.specification,
    scope: ["已发布品规", imported?.fields.characteristic, c.component].filter(Boolean).join(" · "),
    registration: sameRow(c)?.value ?? null, company: c.registrant, role: c.registrant ? role : null,
    version: [imported?.version, code?.release_version, c.version].filter(Boolean).join(" · "),
    di: proof?.di ?? historical?.di ?? null, packing: proof?.packaging?.description ?? null,
    quantity: proof?.packaging?.quantity ?? null, codes: c.codes, current: code, notes: [
      ...(historical?.notes ?? []), ...(c.intake_id && c.intake_sha !== ("sha256" in c.evidence ? c.evidence.sha256 : null)
        ? ["已确认批次与原已发布目录指纹不同，须复核新的原始范围"] : [])
    ],
    evidence: links.filter((link, index) => links.findIndex(other => other.url === link.url &&
      other.location === link.location && other.record === link.record) === index)
  };
}

function deviceSource(u: DeviceRow, anchor?: AssociationSource): AssociationSource {
  const b = u.business;
  // Preserve the full official original. Split only an exact, expected model token.
  const segments = b.model_specification?.normalize("NFKC").split(/[,，]/u).map(value => value.trim()) ?? [];
  const model = segments.length === 2 && anchor?.model
    ? segments.find(value => comparable(value, anchor.model!)) ?? null : null;
  const spec = model ? segments.find(value => value !== model) ?? null : b.model_specification;
  return {
    id: u.id, name: b.product_name, model, specification: spec, rawSpecification: b.model_specification, scope: "最小销售单元 · " + b.issuer,
    registration: b.registration, company: b.registrant, role, version: b.version,
    di: b.di, packing: "最小销售单元", quantity: b.package_quantity, codes: [],
    current: null, notes: u.approved ? u.issues : ["缺少当前版本的独立公开详情核验", ...u.issues],
    evidence: [{ title: b.source.title, url: b.source.url, location: u.location, sha256: u.sha256,
      record: "/ops/udi#record=" + u.record_id, download: "/ops/udi/data/batches/" + u.record_id.split(".")[0] +
        (u.kind === "detail" ? "/original" : "/archive") }]
  };
}

function rank(left: AssociationSource, right: AssociationSource, id: string, revision: string, eligible: boolean): AssociationCandidate {
  const check = (field: string, expected: string | null, observed: string | null, weight: number): AssociationCheck => ({
    field, expected, observed, weight, state: !expected || !observed ? "missing" :
      (field === "UDI-DI" || field === "注册证号" ? expected === observed : comparable(expected, observed)) ? "equal" : "conflict"
  });
  const checks = [
    check("UDI-DI", left.di, right.di, 40),
    check("规格", left.specification, right.specification, 25),
    check("注册证号", left.registration, right.registration, 15),
    check("企业角色", left.role === role ? left.company : null, right.company, 15),
    check("型号", left.model, right.model, 5)
  ];
  const blockers = checks.flatMap(c => c.state === "equal" ? [] : [c.field + (c.state === "conflict" ? "不一致" : "缺证")]);
  if (left.quantity === null || right.quantity === null || !left.packing) blockers.push("包装范围缺少直接证据");
  else if (left.quantity !== right.quantity) blockers.push("最小销售单元内数量不一致");
  if (!eligible) blockers.push("须具备唯一品规范围及同一登记版本的双边直接证据");
  return { id, revision, left, right, score: checks.reduce((sum, c) => sum + (c.state === "equal" ? c.weight : 0), 0),
    eligible, checks, blockers: eligible ? [] : [...blockers, ...left.notes, ...right.notes] };
}

const dbNormalize = "orth_governance.association_normalize";
const officialSearch = JSON.stringify(officialInsuranceBindings);
const focusMatch = (parameter: string) => `(m.record_id = ${parameter} OR EXISTS (
  SELECT 1 FROM orth_governance.udi_record r
  WHERE (r.batch_id,r.ordinal)=(split_part(${parameter},'.',1)::uuid,split_part(${parameter},'.',2)::int)
    AND ('udi_' || md5(jsonb_build_array('nmpa', upper(r.business->>'issuer'),r.business->>'di')::text)) = ANY(m.udi_ids)
) OR EXISTS (
  SELECT 1 FROM ${history} h JOIN ${catalog} c ON
    (c.evidence->>'url',c.evidence->>'sha256',c.evidence->>'sheet_name',c.evidence->>'row_number') =
    (h.original_url,h.sha256,h.location->>'sheet',h.location->>'row')
  WHERE c.id=m.id AND h.record_id=${parameter} AND h.code=ANY(c.codes)
))`;

async function queue(pool: Pool, direction: AssociationDirection, status: string, q: string, after: string, record: string) {
  const words = q.normalize("NFKC").toLowerCase().split(/\s+/u).filter(Boolean);
  const { rows: [result] } = await pool.query<AssociationQueue>(`
    WITH bindings AS (
      SELECT 'hc_' || md5(jsonb_build_array('product_spec',b->>'namespace',b->>'value')::text) AS id, b->>'code' AS code
      FROM jsonb_array_elements($6::jsonb) b
    ), matched AS MATERIALIZED (
      SELECT m.id,m.name,m.model,m.specification,m.code,m.dis,m.status,s.status AS udi_source_status
      FROM ${matters} m LEFT JOIN bindings b USING(id)
      LEFT JOIN ${udiSourceStatus} s ON s.matter_id=m.id AND s.scope=CASE WHEN EXISTS (SELECT FROM orth_catalog.udi_source_head_v1 WHERE scope='production')
        THEN 'production' ELSE 'sample' END
      WHERE CASE WHEN $1='nhsa' THEN m.nhsa ELSE cardinality(m.udi_ids)>0 END
        AND ($2='' OR m.status=$2 OR ($2='pending' AND s.status='pending'))
        AND CASE WHEN $5<>'' THEN ${focusMatch("$5")} ELSE true END
        AND NOT EXISTS (SELECT 1 FROM unnest($3::text[]) word
          WHERE strpos(lower(concat_ws(' ',m.name,m.model,m.specification,m.id,m.code,b.code,
            m.registrant,array_to_string(m.dis,' '),array_to_string(m.udi_ids,' '))), word)=0)
    ), cut AS (
      SELECT * FROM matched WHERE id COLLATE "C" > $4 ORDER BY id COLLATE "C" LIMIT ${pageSize + 1}
    ), page AS (SELECT * FROM cut ORDER BY id COLLATE "C" LIMIT ${pageSize})
    SELECT (SELECT count(*)::int FROM matched) AS total,
      COALESCE((SELECT jsonb_agg(to_jsonb(page) ORDER BY id COLLATE "C") FROM page), '[]') AS items,
      CASE WHEN (SELECT count(*) FROM cut) > ${pageSize} THEN (SELECT max(id COLLATE "C") FROM page) END AS next,
      (SELECT min(id) FROM matched WHERE $5<>'' HAVING count(*)=1) AS focus
  `, [direction, status === "all" ? "" : status, words, after, record, officialSearch]);
  return result;
}

async function findCatalog(pool: Pool, id: string) {
  return (await pool.query<CatalogAnchor>(`SELECT c.*, COALESCE((
    SELECT jsonb_agg(jsonb_build_object('di',p.di,'evidence',p.evidence,'packaging',p.packaging) ORDER BY p.di)
    FROM orth_governance.association_di_proof_v1 p WHERE p.id=c.id
  ),'[]') AS proofs FROM ${catalog} c WHERE c.id=$1`, [id])).rows[0];
}

async function importOf(pool: Pool, c: CatalogAnchor) {
  if (!("sheet_name" in c.evidence)) return undefined;
  return (await pool.query<HistoryAnchor>(`SELECT * FROM ${history} WHERE (original_url,sha256,location->>'sheet',location->>'row') =
    ($1,$2,$3,$4) AND code=ANY($5::text[]) ORDER BY confirmation_order DESC LIMIT 1`,
  [c.evidence.url, c.evidence.sha256, c.evidence.sheet_name, String(c.evidence.row_number), c.codes])).rows[0];
}

async function drugCandidates(pool: Pool, anchor: AssociationSource, linked: string[]) {
  const { rows } = await pool.query<DeviceRow & { eligible: boolean }>(`
    SELECT u.*, CASE WHEN u.id = ANY($2::text[]) THEN orth_governance.association_eligible($1,u.id)
      ELSE false END AS eligible FROM (
      SELECT * FROM ${devices} WHERE id = ANY($2::text[]) OR business->>'di'=$3
        OR ($4<>'' AND business->>'registrant'=$4 AND (business->'registrations' ? $5
          OR ($6<>'' AND strpos(${dbNormalize}(business->>'model_specification'),${dbNormalize}($6))>0)))
      ORDER BY (id = ANY($2::text[])) DESC, (business->>'di'=$3) DESC NULLS LAST,
        (${dbNormalize}(business->>'model_specification') IN
          (${dbNormalize}($6 || $7), ${dbNormalize}($7 || $6))) DESC NULLS LAST, id
      LIMIT 12
    ) u`, [anchor.id, linked, anchor.di, anchor.company ?? "", anchor.registration ?? "", anchor.model ?? "", anchor.specification ?? ""]);
  return rows.map(u => rank(anchor, deviceSource(u, anchor), u.id, u.revision, u.eligible));
}

async function reverseCandidates(pool: Pool, u: DeviceRow) {
  const { rows } = await pool.query<{ id: string }>(`
    SELECT id FROM (
      SELECT c.id, ${dbNormalize}(c.model || c.specification)
        IN (${dbNormalize}($3), ${dbNormalize}($4)) AS exact, false AS imported
      FROM ${catalog} c WHERE cardinality(c.codes)>0 AND
        (EXISTS (SELECT 1 FROM orth_governance.association_di_proof_v1 p WHERE p.id=c.id AND p.di=$1)
         OR c.registrant=$2)
      UNION ALL
      SELECT h.id, ${dbNormalize}((h.fields->>'model') || (h.fields->>'specification'))
        IN (${dbNormalize}($3), ${dbNormalize}($4)), true
      FROM ${history} h WHERE h.fields->>'source_di'=$1 OR (h.company=$2 AND h.fields->>'registration_number'=$5)
    ) eligible ORDER BY exact DESC NULLS LAST, imported, id LIMIT 8
  `, [u.business.di, u.business.registrant, u.business.model_specification ?? "",
    (u.business.model_specification ?? "").split(",").reverse().join(""), u.business.registration]);
  const candidates = await Promise.all(rows.map(async ({ id }) => {
    const c = id.startsWith("hc_") ? await findCatalog(pool, id) : null;
    const h = c ? null : (await pool.query<HistoryAnchor>(`SELECT * FROM ${history} WHERE id=$1`, [id])).rows[0];
    const source = c ? catalogSource(c) : h && historySource(h);
    return source && rank(source, deviceSource(u, source), source.id, c?.version ?? h!.record_id, false);
  }));
  return candidates.filter(candidate => candidate != null);
}

async function readMatter(pool: Pool, id: string): Promise<AssociationMatter | null> {
  const { rows: [m] } = await pool.query<AssociationQueueItem & Pick<AssociationMatter, "udi_source_review"> & { revision: string; udi_ids: string[] }>(
    `SELECT m.id,m.name,m.model,m.specification,m.code,m.dis,m.status,m.revision,m.udi_ids,
      s.status AS udi_source_status, to_jsonb(s) - 'matter_id' AS udi_source_review
      FROM ${matters} m LEFT JOIN ${udiSourceStatus} s ON s.matter_id=m.id AND s.scope=CASE WHEN EXISTS (SELECT FROM orth_catalog.udi_source_head_v1 WHERE scope='production')
        THEN 'production' ELSE 'sample' END WHERE m.id=$1`, [id]);
  if (!m) return null;
  const { udi_ids, ...summary } = m;
  const c = id.startsWith("hc_") ? await findCatalog(pool, id) : undefined;
  const h = c ? await importOf(pool, c) : id.startsWith("raw_")
    ? (await pool.query<HistoryAnchor>(`SELECT * FROM ${history} WHERE id=$1`, [id])).rows[0] : undefined;
  const u = id.startsWith("udi_")
    ? (await pool.query<DeviceRow>(`SELECT * FROM ${devices} WHERE id=$1`, [id])).rows[0] : undefined;
  const anchor = c ? catalogSource(c, h) : h ? historySource(h) : u && deviceSource(u);
  if (!anchor) return null;
  const [{ rows: records }, candidates] = await Promise.all([
    pool.query<AssociationMatter["events"][number]>(`SELECT action,note,operator_name AS operator,
      recorded_at AS date,candidate_id AS candidate FROM ${events} WHERE matter_id=$1 ORDER BY seq DESC LIMIT 50`, [id]),
    u ? reverseCandidates(pool, u) : drugCandidates(pool, anchor, udi_ids)
  ]);
  const reviewPath = c ? "/catalog/archive/product_spec/" + [c.namespace, c.value].map(encodeURIComponent).join("/") : null;
  return { ...summary, anchor, applicationPath: reviewPath, events: records, candidates: candidates.sort((a, b) =>
    b.score - a.score || Number(b.eligible) - Number(a.eligible) || a.id.localeCompare(b.id)) };
}

const decisionErrors: Record<string, [status: number, message: string]> = {
  invalid: [400, "请提交有效的处理信息"],
  missing: [404, "审核事项不存在"],
  stale: [409, "事项或证据版本已变更，请重新核对"],
  state: [409, "当前事项状态不允许此操作"],
  evidence: [409, "存在范围冲突或缺少直接证据，客户仍读取上一版"],
  conflict: [409, "编码范围与已发布关系冲突，客户仍读取上一版"],
  write_failed: [503, "发布写入失败，客户仍读取上一版，请重试"]
};

function validFilters({ direction, status = "pending", q = "", after = "", record = "" }: Request["query"]) {
  const supported = direction === "nhsa" || direction === "udi";
  if (!supported || typeof status !== "string" || !["all", ...statuses].includes(status) ||
      typeof q !== "string" || q.length > 200 || /[\x00-\x1f]/.test(q) ||
      typeof after !== "string" || (after && !matterId.test(after)) ||
      typeof record !== "string" || (record && !collectedId.test(record))) return null;
  return { direction, status, q: q.trim(), after, record } as const;
}

export function createCodeAssociationRouter(pool: Pool, publisher: Pool, operator: string) {
  const router = express.Router();
  router.get("/", (_req, res) => { res.sendStatus(204); });
  router.get("/matters", async (req, res) => {
    const filters = validFilters(req.query);
    if (!filters) { res.status(400).json({ error: "审核队列筛选无效" }); return; }
    const { direction, status, q, after, record } = filters;
    res.json(await queue(pool, direction, status, q, after, record));
  });
  router.param("id", (_req, res, next, id: string) => {
    if (matterId.test(id)) next();
    else res.status(404).json({ error: decisionErrors.missing[1] });
  });
  router.get("/matters/:id", async (req, res) => {
    const item = await readMatter(pool, req.params.id);
    if (item) res.json(item);
    else res.status(404).json({ error: decisionErrors.missing[1] });
  });
  router.post("/matters/:id/decision", express.json({ limit: "8kb" }), async (req, res) => {
    const { action, revision, note, candidate, sourceRevision } = req.body ?? {};
    const publish = action === "publish";
    if (!actions.includes(action) || typeof revision !== "string" || !revisionId.test(revision) ||
        typeof note !== "string" || !note.trim() || note.length > 1000 || note.includes("\0") ||
        (publish && (typeof candidate !== "string" || !/^udi_[a-f0-9]{32}$/.test(candidate) ||
         typeof sourceRevision !== "string" || !revisionId.test(sourceRevision)))) {
      res.status(400).json({ error: "请填写处理依据并提交当前事项与候选版本" });
      return;
    }
    const { rows: [result] } = await publisher.query<{ status: AssociationStatus; error: string | null; event_id: string }>(
      "SELECT * FROM orth_catalog.decide_code_association($1,$2,$3,$4,$5,$6,$7)",
      [req.params.id, revision, action, publish ? candidate : null, publish ? sourceRevision : null, operator, note.trim()]);
    if (result.error) {
      const [status, error] = decisionErrors[result.error] ?? decisionErrors.write_failed;
      res.status(status).json({ error });
    } else res.json({ status: result.status, event: result.event_id });
  });
  return router;
}
