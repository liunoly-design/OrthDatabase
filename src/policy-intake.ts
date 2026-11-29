import { createHash, randomUUID } from "node:crypto";
import express from "express";
import type { Pool, PoolClient } from "pg";
import type { PolicyAssessment, PolicyDraft, PolicyEvidence, PolicyIssuerLevel, PolicyMetadata, PolicyReference, PolicyReview } from "../contracts/policy-library-v1.d.ts";
import { dossierId, sendDossierFile } from "./dossier-file.ts";
import { policyDates, policyIssuerLabels } from "./policy-display.ts";
import { convertPolicy, PolicyConversionError, policyOriginalFormat, validPolicySelector } from "./policy-extract.ts";

type Queryable = Pool | PoolClient;
type Input = Record<string, unknown>;
type AttachmentInput = { name: string; url: string | null; content: Buffer | null; public: boolean };

const maxFile = 8 * 1024 * 1024;
const listSize = 20;
type DateField = typeof policyDates[number][0];
type StoredDraft = Omit<PolicyDraft, keyof PolicyMetadata | "attachments"> & {
  version_label: string; metadata: PolicyMetadata;
};

class InvalidPolicy extends Error {}

function invalid(message: string): never {
  throw new InvalidPolicy(message);
}

function object(value: unknown): Input {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid("请核对登记字段。");
  return value as Input;
}

function field(value: unknown, label: string, limit: number, required: true): string;
function field(value: unknown, label: string, limit: number, required?: false): string | null;
function field(value: unknown, label: string, limit: number, required = false) {
  if ((value === "" || value === null || value === undefined) && !required) return null;
  if (typeof value !== "string" || !value.trim() || value.length > limit || /[\u0000-\u001f\u007f\uD800-\uDFFF]/u.test(value)) {
    invalid(`请核对${label}（最多 ${limit} 字）。`);
  }
  return value.trim();
}

function officialUrl(value: unknown, label: string, required: true): string;
function officialUrl(value: unknown, label: string, required?: false): string | null;
function officialUrl(value: unknown, label: string, required = false) {
  const input = required ? field(value, label, 2048, true) : field(value, label, 2048);
  if (input === null) return null;
  try {
    const url = new URL(input);
    if (url.protocol === "https:" && !url.username && !url.password) return url.href;
  } catch {
    // Report validation errors through the intake response.
  }
  return invalid(`${label}必须是无凭据的 HTTPS 链接。`);
}

function date(value: unknown, label: string, required = false, month = false) {
  const input = required ? field(value, label, 10, true) : field(value, label, 10);
  if (!input) return null;
  const full = month ? input + "-01" : input;
  if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(full)) invalid(`请核对${label}。`);
  const parsed = new Date(full);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== full) invalid(`请核对${label}。`);
  return input;
}

function fileName(value: unknown) {
  const name = field(value, "文件名", 180, true);
  if (/[\\/]/.test(name) || name === "." || name === "..") invalid("文件名不能包含路径。");
  return name;
}

function fileContent(value: unknown) {
  if (typeof value !== "string" || !value || value.length > Math.ceil(maxFile / 3) * 4 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) invalid("请上传有效文件，单件最大 8 MiB。");
  const content = Buffer.from(value, "base64");
  if (!content.length || content.length > maxFile || content.toString("base64") !== value) {
    invalid("请上传有效文件，单件最大 8 MiB。");
  }
  return content;
}

function selectorField(value: unknown) {
  const selector = field(value, "正文容器", 120) ?? "";
  if (!validPolicySelector(selector)) invalid("正文容器只接受单个 ID、类名或标签。");
  return selector;
}

function parseRegistration(value: unknown) {
  const input = object(value);
  const dates = Object.fromEntries(policyDates.map(([key, label]) =>
    [key, date(input[key], label, key === "published_date", key === "guidance_month")]
  )) as Pick<PolicyMetadata, DateField>;
  const metadata: PolicyMetadata = {
    ...dates,
    title: field(input.title, "政策标题", 240, true),
    summary: field(typeof input.summary === "string" ? input.summary.replace(/\s+/gu, " ") : input.summary, "摘要", 800, true),
    region: field(input.region, "地区", 60, true),
    category: field(input.category, "产品分类", 120, true),
    document_number: field(input.document_number, "发文字号", 120),
    round: field(input.round, "采购轮次", 160, true),
    version_label: field(input.version_label, "原件版本", 80, true),
    source_url: officialUrl(input.source_url, "官方原文网址", true)
  };
  const policyId = field(input.policy_id, "政策 ID", 36);
  if (policyId && !dossierId.test(policyId)) invalid("政策 ID 无效。");
  const original = object(input.original);
  const name = fileName(original.name);
  const format = policyOriginalFormat(name);
  if (!format) invalid("正文原件支持 HTML、PDF、DOCX、TXT 或 Markdown。");
  const selector = selectorField(input.selector);
  if (selector && format !== "html") invalid("正文容器仅适用于 HTML 原件。");
  const content = fileContent(original.content);
  const entries = input.attachments ?? [];
  if (!Array.isArray(entries) || entries.length > 12) invalid("每个版本最多登记 12 件附件。");
  const attachments: AttachmentInput[] = entries.map(value => {
    const attachment = object(value);
    const name = fileName(attachment.name);
    const url = officialUrl(attachment.url, "附件官网链接");
    const content = attachment.content ? fileContent(attachment.content) : null;
    if (!url && !content) invalid("每件附件须提供官网链接或上传原文件。");
    if (typeof attachment.public !== "boolean") invalid("请逐件确认附件的公开范围。");
    return { name, url, content, public: attachment.public };
  });
  if (attachments.reduce((bytes, item) => bytes + (item.content?.length ?? 0), content.length) > 24 * 1024 * 1024) {
    invalid("原件与附件的上传总量不能超过 24 MiB。");
  }
  return { metadata, policyId, name, content, selector, attachments };
}

function reviewNote(value: unknown) {
  return typeof value === "string" && value.length <= 500 &&
    !/[\u0000-\u001f\u007f\uD800-\uDFFF]/u.test(value) ? value.trim() : "";
}

function assessmentEvidence(value: unknown, label: string): PolicyEvidence | null {
  if (value == null) return null;
  const input = object(value);
  if (!input.text && !input.source_url) return null;
  return {
    text: field(input.text, label, 500, true),
    source_url: officialUrl(input.source_url, label + "链接", true)
  };
}

function assessmentReference(value: unknown, label: string): PolicyReference | null {
  if (value == null) return null;
  const input = object(value);
  if (!input.title && !input.source_url && !input.version_id) return null;
  const version_id = field(input.version_id, label + "版本 ID", 36);
  if (version_id && !dossierId.test(version_id)) invalid(label + "版本 ID 无效。");
  return {
    title: field(input.title, label + "标题", 240, true),
    source_url: officialUrl(input.source_url, label + "链接", true),
    version_id
  };
}

function parseAssessment(value: unknown): PolicyAssessment {
  const input = object(value);
  const level = field(input.issuer_level, "发文层级", 20);
  const issuer = field(input.issuer, "发文机关", 240);
  if ((level && !Object.hasOwn(policyIssuerLabels, level)) || !!level !== !!issuer) {
    invalid("请同时填写发文层级和发文机关。");
  }
  const forwarded_from = assessmentReference(input.forwarded_from, "转发原文");
  if (forwarded_from && level !== "provincial") invalid("请选择省级发文层级后登记转发原文。");
  const effective_from = date(input.effective_from, "首次生效日期");
  const expires_on = date(input.expires_on, "整份失效日期");
  if (input.open_ended !== undefined && typeof input.open_ended !== "boolean") invalid("请核对开放效力期限。");
  const open_ended = input.open_ended === true;
  const effective_basis = assessmentEvidence(input.effective_basis, "生效依据");
  const expiry_basis = assessmentEvidence(input.expiry_basis, "整份失效依据");
  if (!!effective_from !== !!effective_basis || open_ended && (!effective_from || expires_on)) {
    invalid("生效日期与依据需同时填写。开放期限须有生效日期和依据，且没有整份失效日期。");
  }
  if (!!expires_on !== !!expiry_basis || (effective_from && expires_on && expires_on <= effective_from)) {
    invalid("整份失效日期与依据需同时填写；如有生效日期，失效日期须在其之后。");
  }
  const entries = input.partial_expiries ?? [];
  if (!Array.isArray(entries) || entries.length > 30) invalid("每个政策版本最多登记 30 项部分失效条款。");
  const partial_expiries = entries.map(entry => {
    const item = object(entry);
    const paragraph_id = field(item.paragraph_id, "原段落编号", 16);
    if (paragraph_id && !/^p-[1-9]\d*$/.test(paragraph_id)) invalid("原段落编号须与正文预览一致。");
    const expiry = date(item.expires_on, "部分失效日期", true)!;
    if ((effective_from && expiry < effective_from) || (expires_on && expiry >= expires_on)) {
      invalid("部分失效日期须在文件的生效期间内。");
    }
    const basis = assessmentEvidence(item.basis, "部分失效依据");
    const subsequent = assessmentReference(item.subsequent, "后续文件");
    if (!basis || !subsequent) invalid("请填写部分失效依据和后续文件。");
    return {
      clause: field(item.clause, "失效条款或适用范围", 500, true), paragraph_id,
      region: field(item.region, "部分失效地区", 120, true), expires_on: expiry, basis, subsequent
    };
  });
  return {
    issuer_level: level as PolicyIssuerLevel | null, issuer, forwarded_from,
    effective_from, open_ended, effective_basis, expires_on, expiry_basis, partial_expiries
  };
}

function sha(content: Buffer) {
  return createHash("sha256").update(content).digest("hex");
}

async function getDraft(db: Queryable, id: string, includeReview = false): Promise<PolicyDraft | null> {
  const { rows: [draft] } = await db.query<StoredDraft>(`
    SELECT id,policy_id,version_label,state,attempt,error,selector,converter,
      original_name,original_sha256,paragraphs,metadata,withdrawal_note
      FROM orth_governance.policy_version WHERE id = $1`, [id]);
  if (!draft) return null;
  const { metadata, ...version } = draft;
  const { rows } = await db.query<PolicyDraft["attachments"][number]>(`
    SELECT id,name,url,sha256,approved_for_public AS public,content IS NOT NULL AS downloadable
      FROM orth_governance.policy_attachment WHERE version_id = $1 ORDER BY position`, [id]);
  const result = { ...metadata, ...version, attachments: rows };
  if (!includeReview || result.state !== "published") return result;
  const { rows: [review] } = await db.query<PolicyReview>(`
    SELECT revision,facts,note FROM orth_governance.policy_assessment WHERE version_id = $1 ORDER BY revision DESC LIMIT 1
  `, [id]);
  return { ...result, review: review ?? null };
}

async function register(pool: Pool, input: ReturnType<typeof parseRegistration>, operator: string) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { metadata, name, selector, content } = input;
    let policyId = input.policyId;
    if (!policyId) {
      const source = new URL(metadata.source_url);
      source.hash = "";
      await client.query(`INSERT INTO orth_governance.policy_notice (id,source_key) VALUES ($1,$2)
        ON CONFLICT (source_key) DO NOTHING`, [randomUUID(), source.href]);
      const { rows: [notice] } = await client.query<{ id: string }>(
        "SELECT id FROM orth_governance.policy_notice WHERE source_key = $1", [source.href]);
      policyId = notice.id;
    } else {
      const existing = await client.query("SELECT 1 FROM orth_governance.policy_notice WHERE id = $1", [policyId]);
      if (!existing.rowCount) { await client.query("ROLLBACK"); return "missing"; }
    }
    const id = randomUUID();
    const inserted = await client.query(`
      INSERT INTO orth_governance.policy_version
        (id,policy_id,version_label,metadata,original_name,original_sha256,original_content,selector,submitted_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
        ON CONFLICT (policy_id,version_label) WHERE state <> 'withdrawn' DO NOTHING`,
      [id, policyId, metadata.version_label, metadata, name, sha(content), content, selector, operator]);
    if (!inserted.rowCount) { await client.query("ROLLBACK"); return "version_used"; }
    for (const [position, attachment] of input.attachments.entries()) {
      await client.query(`INSERT INTO orth_governance.policy_attachment
        (id,version_id,position,name,url,sha256,content,approved_for_public) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [randomUUID(), id, position, attachment.name, attachment.url, attachment.content && sha(attachment.content),
        attachment.content, attachment.public]);
    }
    const draft = await getDraft(client, id);
    await client.query("COMMIT");
    return draft;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export function createPolicyIntakeRouter(pool: Pool, publisher: Pool, operator: string) {
  const router = express.Router();
  const json = express.json({ limit: "33mb" });
  router.get("/", (_req, res) => { res.json({ name: "政策采集" }); });
  router.param("id", (_req, res, next, id: string) => {
    if (dossierId.test(id)) next();
    else res.sendStatus(404);
  });
  router.get("/versions", async (req, res) => {
    const { before, q = "" } = req.query;
    if ((before !== undefined && (typeof before !== "string" || !/^[1-9]\d{0,17}$/.test(before))) ||
      typeof q !== "string" || q.length > 200 || q.includes("\0")) {
      res.status(400).json({ error: "invalid_request" });
      return;
    }
    const { rows } = await pool.query<{
      id: string; policy_id: string; version_label: string; state: PolicyDraft["state"]; title: string; position: string;
    }>(`SELECT id,policy_id,version_label,state,metadata->>'title' AS title,sequence::text AS position
          FROM orth_governance.policy_version
          WHERE ($1::bigint IS NULL OR sequence < $1)
            AND strpos(lower(concat_ws(' ',policy_id,version_label,metadata->>'title',metadata->>'document_number')), lower($2)) > 0
          ORDER BY sequence DESC LIMIT $3`, [before ?? null, q.trim(), listSize + 1]);
    const items = rows.slice(0, listSize);
    res.json({
      items: items.map(({ position: _position, ...item }) => item),
      next_cursor: rows.length > listSize ? items.at(-1)!.position : null
    });
  });
  router.get("/versions/:id", async (req, res) => {
    const result = await getDraft(pool, req.params.id, true);
    if (result) res.json(result);
    else res.sendStatus(404);
  });
  router.post("/versions", json, async (req, res) => {
    try {
      const result = await register(pool, parseRegistration(req.body), operator);
      if (result === "missing") res.status(404).json({ error: "policy_not_found" });
      else if (result === "version_used") res.status(409).json({ error: result });
      else res.status(201).json(result);
    } catch (error) {
      if (!(error instanceof InvalidPolicy)) throw error;
      res.status(400).json({ error: "invalid_policy", message: error.message });
    }
  });
  router.post("/versions/:id/convert", json, async (req, res) => {
    const { id } = req.params;
    const { rows: [draft] } = await pool.query<{
      original_name: string; original_content: Buffer; selector: string; title: string; state: string; attempt: number;
    }>(`
      SELECT original_name,original_content,selector,metadata->>'title' AS title,state,attempt
        FROM orth_governance.policy_version WHERE id = $1`, [id]);
    if (!draft) { res.sendStatus(404); return; }
    if (draft.state === "published" || draft.state === "withdrawn") { res.status(409).json({ error: "state" }); return; }
    let selector: string;
    try {
      const body = object(req.body);
      selector = body.selector === undefined ? draft.selector : selectorField(body.selector);
      if (selector && policyOriginalFormat(draft.original_name) !== "html") invalid("正文容器仅适用于 HTML 原件。");
    } catch (error) {
      if (!(error instanceof InvalidPolicy)) throw error;
      res.status(400).json({ error: "invalid_policy", message: error.message });
      return;
    }
    let result: Awaited<ReturnType<typeof convertPolicy>> | undefined;
    let reason: string | null = null;
    try {
      result = await convertPolicy(draft.original_name, draft.original_content, selector, draft.title);
    } catch (error) {
      if (!(error instanceof PolicyConversionError)) console.error("Policy extraction failed", error);
      reason = error instanceof PolicyConversionError ? error.message : "暂时无法转换正文，请重试或联系运营支持。";
    }
    const saved = await pool.query(`
      UPDATE orth_governance.policy_version
        SET state = $2, selector = $3, attempt = attempt + 1, error = $4, converter = $5,
          paragraphs = $6, markdown = $7
        WHERE id = $1 AND attempt = $8 AND state NOT IN ('published','withdrawn')`,
    [id, result ? "ready" : "failed", selector, reason, result?.converter ?? null,
      result ? JSON.stringify(result.paragraphs) : null, result?.markdown ?? null, draft.attempt]);
    if (!saved.rowCount) { res.status(409).json({ error: "conversion_changed" }); return; }
    res.json(await getDraft(pool, id));
  });
  router.post("/versions/:id/publish", json, async (req, res) => {
    const { confirmed, attempt } = req.body ?? {};
    const note = reviewNote(req.body?.note);
    if (confirmed !== true || !Number.isInteger(attempt) || attempt < 1 || attempt > 2147483647 || !note) {
      res.status(400).json({ error: "confirmation_required" });
      return;
    }
    const { rows: [{ outcome }] } = await publisher.query<{ outcome: string }>(
      "SELECT orth_catalog.publish_policy($1,$2,$3,$4) AS outcome", [req.params.id, attempt, operator, note]);
    if (outcome === "published") res.json(await getDraft(pool, req.params.id));
    else res.status(outcome === "missing" ? 404 : 409).json({ error: outcome });
  });
  router.post("/versions/:id/assessment", express.json({ limit: "512kb" }), async (req, res) => {
    try {
      const { facts, revision, note } = object(req.body);
      const reviewed = reviewNote(note);
      if (typeof revision !== "number" || !Number.isInteger(revision) || revision < 0 || revision >= 2147483647 || !reviewed) {
        invalid("请核对效力审核版本并填写审核记录。");
      }
      const { rows: [{ outcome }] } = await publisher.query<{ outcome: string }>(
        "SELECT orth_catalog.save_policy_assessment($1,$2,$3,$4,$5) AS outcome",
        [req.params.id, revision, parseAssessment(facts), operator, reviewed]);
      if (outcome === "saved") res.json(await getDraft(pool, req.params.id, true));
      else if (outcome === "assessment_paragraph") invalid("原段落编号须对应当前公开版本的正文。");
      else if (outcome === "assessment_reference") invalid("请核对转发原文或后续文件。关联的归档版本须已公开，且官网链接须与该版本一致。");
      else res.status(outcome === "missing" ? 404 : 409).json({ error: outcome });
    } catch (error) {
      if (!(error instanceof InvalidPolicy)) throw error;
      res.status(400).json({ error: "invalid_policy", message: error.message });
    }
  });
  router.post("/versions/:id/withdraw", json, async (req, res) => {
    const { id } = req.params;
    const note = reviewNote(req.body?.note);
    if (!note) { res.status(400).json({ error: "review_note_required" }); return; }
    await pool.query(`
      UPDATE orth_governance.policy_version
        SET state = 'withdrawn', error = NULL, converter = NULL, paragraphs = NULL, markdown = NULL,
            withdrawn_at = clock_timestamp(), withdrawn_by = $2, withdrawal_note = $3
        WHERE id = $1 AND state NOT IN ('published','withdrawn')`, [id, operator, note]);
    const draft = await getDraft(pool, id);
    if (!draft) res.sendStatus(404);
    else if (draft.state === "withdrawn") res.json(draft);
    else res.status(409).json({ error: "state" });
  });
  router.get("/versions/:id/original", async (req, res) => {
    const { rows: [file] } = await pool.query<{ name: string; content: Buffer }>(`
      SELECT original_name AS name, original_content AS content
        FROM orth_governance.policy_version WHERE id = $1`, [req.params.id]);
    if (file) sendDossierFile(res, { ...file, mime: "application/octet-stream" });
    else res.sendStatus(404);
  });
  router.get("/versions/:id/attachments/:fileId", async (req, res) => {
    if (!dossierId.test(req.params.fileId)) { res.sendStatus(404); return; }
    const { rows: [file] } = await pool.query<{ name: string; content: Buffer }>(`
      SELECT name,content FROM orth_governance.policy_attachment
        WHERE version_id = $1 AND id = $2 AND content IS NOT NULL`, [req.params.id, req.params.fileId]);
    if (file) sendDossierFile(res, { ...file, mime: "application/octet-stream" });
    else res.sendStatus(404);
  });
  return router;
}
