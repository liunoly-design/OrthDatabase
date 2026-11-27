import { randomUUID } from "node:crypto";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import sharp from "sharp";
import express from "express";
import type { Pool } from "pg";
import type { DossierSubmission, DossierTarget } from "../contracts/product-materials-v1.d.ts";
import { dossierId, sendDossierFile } from "./dossier-file.ts";
import { dossierKinds, enterpriseRoles, fileKinds, hospitalAmounts, hospitalEvents } from "./product-materials-labels.ts";

const stableId = /^(?:hc|udi)_[a-f0-9]{32}$/;
const revisionPattern = /^[a-f0-9]{32}$/;
const fileSize = 8 * 1024 * 1024;
const submissionColumns = `id,kind,status,business,evidence,mime,previous_id,target_revision,submitted_at,review_note,public_source`;
const asObject = (input: unknown): Record<string, unknown> =>
  input !== null && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
const asText = (input: unknown, max: number) =>
  typeof input === "string" && input.trim().length > 0 && input.trim().length <= max &&
    !/[\u0000-\u001f\u007f]/.test(input) ? input.trim() : null;

function isoDate(input: unknown) {
  if (typeof input !== "string" || !/^\d{4}-\d\d-\d\d$/.test(input) || input.startsWith("0000")) return null;
  const date = new Date(input);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== input ? null : input;
}

function webUrl(input: unknown) {
  const value = asText(input, 1500);
  if (!value) return null;
  try {
    const url = new URL(value);
    if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch {
    // A URL is a reference for the reviewer. The server never fetches it.
  }
  return null;
}

function evidenceOf(body: Record<string, unknown>) {
  const url = webUrl(body.evidence_url);
  const reference = asText(body.evidence_reference, 180);
  const scope = asText(body.evidence_scope, 300);
  return url && reference && scope ? { url, reference, scope } : null;
}

function publicSourceOf(body: Record<string, unknown>) {
  if (!body.public_source_url && !body.public_source_title) return null;
  const url = webUrl(body.public_source_url);
  const title = asText(body.public_source_title, 180);
  return url?.startsWith("https://") && title ? { url, title } : undefined;
}

function parseFact(kind: string, body: Record<string, unknown>, target: DossierTarget) {
  const evidence = evidenceOf(body);
  if (!evidence) return null;
  if (kind === "registration") {
    const number = asText(body.number, 100);
    const product_name = asText(body.product_name, 180);
    const registrant = asText(body.registrant, 180);
    const version = asText(body.version, 100);
    const status = body.status;
    const valid_from = isoDate(body.valid_from);
    const valid_to = isoDate(body.valid_to);
    if (!number || !product_name || !version || (status !== "current" && status !== "historical") ||
        (body.registrant && !registrant) || (body.valid_from && !valid_from) || (body.valid_to && !valid_to) ||
        (valid_from && valid_to && valid_from > valid_to)) return null;
    return { slot: number, business: { number, product_name, registrant, version, status, valid_from, valid_to }, evidence };
  }
  const name = asText(body.name, 180);
  if (!name) return null;
  if (kind === "enterprise") {
    const role = enterpriseRoles.find(role => role === body.role);
    return role ? { slot: JSON.stringify([name, role]), business: { name, role }, evidence } : null;
  }
  const subject_code = asText(body.subject_code, 100);
  const date = isoDate(body.date);
  const event = asText(body.event, 20);
  const amount_kind = asText(body.amount_kind, 20);
  const amount = asText(body.amount, 24);
  const unit = asText(body.unit, 40);
  const reference = asText(body.record_reference, 180);
  const objectKey = asText(body.evidence_object_key, 200);
  const scoped = objectKey === target.system_id || objectKey === [target.kind, target.key.namespace, target.key.value].join("/");
  const hospitalMatches = asText(body.evidence_hospital, 180) === name;
  if (!scoped || !hospitalMatches || !event || !Object.hasOwn(hospitalEvents, event) || !date || !reference ||
      (body.subject_code && !subject_code) || (body.unit && !unit) ||
      (amount_kind && !Object.hasOwn(hospitalAmounts, amount_kind)) ||
      (body.amount && (!amount || !/^\d{1,16}(?:\.\d{1,2})?$/.test(amount))) ||
      Boolean(amount) !== Boolean(amount_kind) || (amount_kind === "unit" && !unit) ||
      (unit && amount_kind !== "unit")) return null;
  return { slot: JSON.stringify([name, subject_code, event, reference]),
    business: { name, subject_code, date, event, amount_kind, amount, unit },
    evidence: { ...evidence, object_key: objectKey, hospital: name, record_reference: reference } };
}

const pdfActions = new Set(["AA", "OpenAction", "JS", "JavaScript", "Launch", "EmbeddedFiles",
  "RichMedia", "XFA", "SubmitForm", "ImportData", "GoToR", "GoToE"]);
const imageFormats = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp" } as const;

function inertPdfObject(value: unknown): boolean {
  if (value instanceof PDFRawStream) return inertPdfObject(value.dict);
  if (value instanceof PDFArray) return value.asArray().every(inertPdfObject);
  if (value instanceof PDFDict) return value.entries().every(([key, child]) => inertPdfObject(key) && inertPdfObject(child));
  return !(value instanceof PDFName && pdfActions.has(value.decodeText()));
}

async function validatedMime(content: Buffer) {
  try {
    if (content.subarray(0, 5).toString("ascii") === "%PDF-") {
      const trailer = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(content.subarray(-1024).toString("latin1"));
      const offset = trailer ? Number(trailer[1]) : -1;
      if (offset < 1 || offset >= content.length || !/^(?:xref\s|\d+ \d+ obj\s)/.test(
        content.subarray(offset, offset + 40).toString("latin1")
      )) return null;
      const document = await PDFDocument.load(content, { throwOnInvalidObject: true, updateMetadata: false });
      if (!document.getPageCount() || document.isEncrypted ||
          !document.context.enumerateIndirectObjects().every(([, object]) => inertPdfObject(object))) return null;
      return "application/pdf";
    }
    const png = content.subarray(0, 8).toString("hex") === "89504e470d0a1a0a";
    const jpeg = content.subarray(0, 3).toString("hex") === "ffd8ff";
    const webp = content.subarray(0, 4).toString("ascii") === "RIFF" && content.subarray(8, 12).toString("ascii") === "WEBP";
    if (!png && !jpeg && !webp) return null;
    const image = sharp(content, { failOn: "warning", limitInputPixels: 20_000_000 });
    const { format, pages } = await image.metadata();
    if (!format || !Object.hasOwn(imageFormats, format) || (pages ?? 1) !== 1) return null;
    // Metadata alone can succeed on a truncated image.
    await image.raw().toBuffer();
    return imageFormats[format as keyof typeof imageFormats];
  } catch {
    return null;
  }
}

async function parseFile(kind: string, body: Record<string, unknown>, pool: Pool, target: DossierTarget) {
  const name = asText(body.name, 180);
  const version = asText(body.version, 100);
  if (!name || /[/\\]/.test(name) || !version) return { error: "invalid_material" };
  if (typeof body.content !== "string" || !body.content) return { error: "file_required" };
  if (body.content.length > 4 * Math.ceil(fileSize / 3)) return { error: "file_too_large" };
  const content = Buffer.from(body.content, "base64");
  if (!content.length || content.toString("base64") !== body.content) return { error: "invalid_file" };
  if (content.length > fileSize) return { error: "file_too_large" };
  const mime = await validatedMime(content);
  const photo = kind === "certificate-photo";
  if (!mime || (photo && !mime.startsWith("image/"))) return { error: "invalid_file" };
  const suffix = mime === "application/pdf" ? /\.pdf$/i : mime === "image/jpeg" ? /\.jpe?g$/i
    : mime === "image/png" ? /\.png$/i : /\.webp$/i;
  if (!suffix.test(name)) return { error: "invalid_file" };
  if (!photo) return { slot: "", business: { name, version }, mime, content };
  const certificateId = typeof body.certificate_id === "string" && dossierId.test(body.certificate_id) ? body.certificate_id : null;
  if (!certificateId) return { error: "certificate_required" };
  const { rows: [certificate] } = await pool.query<{ number: string; version: string }>(`
    SELECT business->>'number' AS number,business->>'version' AS version FROM orth_catalog.dossier_v1
    WHERE (object_kind,namespace,value,kind,id) = ($1,$2,$3,'registration',$4)
  `, [target.kind, target.key.namespace, target.key.value, certificateId]);
  if (!certificate) return { error: "certificate_required" };
  return { slot: certificate.number, business: { name, version, certificate_number: certificate.number,
    certificate_version: certificate.version, certificate_id: certificateId }, mime, content };
}

const targetColumns = "kind, jsonb_build_object('namespace', namespace, 'value', value) AS key, system_id, revision, name, model, specification";

export function createProductMaterialsRouter(pool: Pool, publisherPool: Pool, operator: string) {
  const router = express.Router();
  router.get("/", (_req, res) => { res.json({}); });
  router.get("/targets", async (req, res) => {
    const query = req.query.q === undefined ? "" : asText(req.query.q, 200);
    if (query === null) { res.status(400).json({ error: "invalid_search" }); return; }
    const terms = query.split(/\s+/).filter(Boolean);
    const { rows } = await pool.query<DossierTarget>(`
      SELECT ${targetColumns} FROM orth_catalog.dossier_target_v1
      WHERE NOT EXISTS (SELECT 1 FROM unnest($1::text[]) term
        WHERE strpos(lower(concat_ws(' ',name,model,specification,system_id,value)),lower(term)) = 0)
      ORDER BY (system_id = $2) DESC, name, kind, namespace, value LIMIT 21
    `, [terms, query]);
    res.json({ items: rows.slice(0, 20), has_more: rows.length > 20 });
  });
  router.get("/targets/:id", async (req, res) => {
    if (!stableId.test(req.params.id)) { res.sendStatus(404); return; }
    const { rows: [target] } = await pool.query<DossierTarget>(
      `SELECT ${targetColumns} FROM orth_catalog.dossier_target_v1 WHERE system_id = $1`, [req.params.id]);
    if (!target) { res.sendStatus(404); return; }
    const { rows: submissions } = await pool.query<DossierSubmission>(`
      SELECT ${submissionColumns}, EXISTS(SELECT 1 FROM orth_catalog.dossier_v1 visible WHERE visible.id = d.id) AS visible
      FROM orth_governance.dossier_submission d
      WHERE (object_kind,namespace,value) = ($1,$2,$3)
      ORDER BY (target_revision = $4 AND status = 'published') DESC, submitted_at DESC, id DESC LIMIT 100
    `, [target.kind, target.key.namespace, target.key.value, target.revision]);
    res.json({ target, submissions });
  });
  router.post("/submissions", express.json({ limit: "12mb" }), async (req, res) => {
    const body = asObject(req.body);
    const kind = asText(body.kind, 30);
    if (!kind || !Object.hasOwn(dossierKinds, kind) || typeof body.target_id !== "string" ||
        !stableId.test(body.target_id) || typeof body.target_revision !== "string" || !revisionPattern.test(body.target_revision)) {
      res.status(400).json({ error: "invalid_material" }); return;
    }
    const { rows: [target] } = await pool.query<DossierTarget>(
      `SELECT ${targetColumns} FROM orth_catalog.dossier_target_v1 WHERE system_id = $1 AND revision = $2`,
      [body.target_id, body.target_revision]);
    if (!target) { res.status(409).json({ error: "target_changed" }); return; }
    const file = Object.hasOwn(fileKinds, kind) ? await parseFile(kind, body, pool, target) : null;
    if (file && "error" in file) { res.status(400).json({ error: file.error }); return; }
    const fact = file ? null : parseFact(kind, body, target);
    const data = file ?? fact;
    const publicSource = fact ? publicSourceOf(body) : null;
    if (publicSource === undefined) { res.status(400).json({ error: "invalid_public_source" }); return; }
    if (!data) { res.status(400).json({ error: "evidence_required" }); return; }
    const { rows: [draft] } = await pool.query<DossierSubmission>(`
      INSERT INTO orth_governance.dossier_submission
        (id,object_kind,namespace,value,target_revision,kind,slot,business,evidence,public_source,mime,content,previous_id,submitted_by)
      SELECT $1,t.kind,t.namespace,t.value,t.revision,$6,$7,$8,$9,$10,$11,$12,prior.id,$13
      FROM orth_catalog.dossier_target_v1 t
      LEFT JOIN orth_governance.dossier_submission prior
        ON (prior.object_kind,prior.namespace,prior.value,prior.target_revision,prior.kind,prior.slot) =
           (t.kind,t.namespace,t.value,t.revision,$6,$7) AND prior.status = 'published'
      WHERE (t.kind,t.namespace,t.value,t.revision) = ($2,$3,$4,$5)
      RETURNING ${submissionColumns}
    `, [randomUUID(), target.kind, target.key.namespace, target.key.value, target.revision, kind, data.slot,
      data.business, fact?.evidence ?? null, publicSource, file?.mime ?? null, file?.content ?? null, operator]);
    if (draft) res.status(201).json(draft);
    else res.status(409).json({ error: "target_changed" });
  });
  router.get("/submissions/:id/file", async (req, res) => {
    if (!dossierId.test(req.params.id)) { res.sendStatus(404); return; }
    const { rows: [file] } = await pool.query(
      "SELECT business->>'name' AS name, mime, content FROM orth_governance.dossier_submission WHERE id = $1 AND content IS NOT NULL",
      [req.params.id]);
    if (file) sendDossierFile(res, file, true);
    else res.sendStatus(404);
  });
  router.post("/submissions/:id/:decision", express.json({ limit: "16kb" }), async (req, res) => {
    const { id, decision } = req.params;
    if (!dossierId.test(id) || (decision !== "publish" && decision !== "reject")) { res.sendStatus(404); return; }
    const body = asObject(req.body);
    if (decision === "publish" && body.confirmed !== true) {
      res.status(400).json({ error: "confirmation_required" }); return;
    }
    const note = asText(body.note, 500);
    if (!note) { res.status(400).json({ error: "review_note_required" }); return; }
    const { rows: [{ status }] } = await publisherPool.query<{ status: string }>(
      "SELECT orth_catalog.decide_dossier($1,$2,$3,$4) AS status", [id, decision, operator, note]);
    if (status === "published" || status === "rejected") res.json({ status });
    else res.status(status === "missing" ? 404 : 409).json({ error: status });
  });
  return router;
}
