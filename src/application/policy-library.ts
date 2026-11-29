import express from "express";
import type { Pool } from "pg";
import type { PolicyAssessment, PolicyDetail, PolicyListItem, PolicyMetadata, PolicyReference, PolicySearch } from "../../contracts/policy-library-v1.d.ts";
import { dossierId, sendDossierFile } from "../dossier-file.ts";
import { policyEffectLabels, policyIssuerLabels, policyVersionUrl } from "../policy-display.ts";
import { beijingQueryDay } from "./catalog-applicability.ts";
import { pageCsp, publicPage } from "./page.ts";
import { webShell } from "./catalog-web.ts";

const pageSize = 24;
type VersionRow = Omit<PolicyListItem, keyof PolicyMetadata> & { metadata: PolicyMetadata; version_label: string };
type DetailRow = VersionRow & Pick<PolicyDetail, "paragraphs" | "attachments" | "versions"> & { facts: PolicyAssessment | null };

function policyItem({ metadata, ...fields }: VersionRow): PolicyListItem {
  return { ...metadata, ...fields };
}

function effectColumns(day: string) {
  return `
    facts->>'issuer_level' AS issuer_level,
    (facts->'forwarded_from'->>'source_url' IS NOT NULL) AS provincial_forwarding,
    CASE
      WHEN facts->>'expires_on' <= ${day} THEN 'expired'
      WHEN facts->>'effective_from' > ${day} THEN 'pending'
      WHEN facts->>'effective_from' <= ${day}
        AND (facts->>'open_ended' = 'true' OR facts->>'expires_on' > ${day}) THEN 'active'
      ELSE 'unverified'
    END AS effect,
    EXISTS (
      SELECT 1 FROM jsonb_array_elements(facts->'partial_expiries') AS entry WHERE entry->>'expires_on' <= ${day}
    ) AS partially_expired`;
}

// Match the published notice and round together. An umbrella notice can apply to
// several categories while retaining a single version and favorite identity.
const applicableCategories = `ARRAY(
  SELECT metadata->>'category'
  UNION
  SELECT unnest(event.categories) FROM orth_catalog.procurement_event_v1 AS event
  WHERE event.round_id = metadata->>'round' AND event.source->>'url' = metadata->>'source_url'
  ORDER BY 1
)`;

const searchSql = `
  WITH terms AS MATERIALIZED (
    SELECT DISTINCT orth_catalog.policy_search_text(input) AS term FROM unnest($3::text[]) AS q(input)
  ), latest AS MATERIALIZED (
    SELECT DISTINCT ON (policy_id) id,policy_id,version_label,metadata,markdown
      FROM orth_catalog.policy_version_v1 ORDER BY policy_id,published_date DESC,sequence DESC
  ), scoped AS MATERIALIZED (
    SELECT latest.*, ${applicableCategories} AS applicable_categories, ${effectColumns("$8::text")}
    FROM latest LEFT JOIN orth_catalog.policy_assessment_v1 a ON a.version_id = latest.id
  ), matches AS MATERIALIZED (
    SELECT id,policy_id,version_label,metadata,applicable_categories,issuer_level,effect,provincial_forwarding,partially_expired
    FROM scoped
      WHERE ($1 = '' OR metadata->>'region' = $1)
        AND ($2 = '' OR $2 = ANY(applicable_categories))
        AND ($6 = '' OR issuer_level = $6)
        AND effect = $7
        AND NOT EXISTS (
          SELECT 1 FROM terms
          WHERE term <> '' AND strpos(orth_catalog.policy_search_text(concat_ws(' ', metadata->>'title',
            metadata->>'document_number', metadata->>'round', markdown)), term) = 0
        )
  ), page AS (
    SELECT * FROM matches ORDER BY metadata->>'published_date' DESC,policy_id OFFSET $4 LIMIT $5
  )
  SELECT (SELECT count(*)::int FROM matches) total,
    ARRAY(SELECT DISTINCT metadata->>'region' FROM latest ORDER BY 1) regions,
    ARRAY(SELECT DISTINCT unnest(applicable_categories) FROM scoped ORDER BY 1) categories,
    COALESCE((SELECT jsonb_agg(to_jsonb(page) ORDER BY metadata->>'published_date' DESC,policy_id) FROM page), '[]') items
`;

async function search(pool: Pool, query: { [key: string]: unknown }, day: string) {
  const { q = "", region = "", category = "", page = "1", level = "", effect = "active" } = query;
  if (typeof q !== "string" || q.length > 200 || typeof region !== "string" || region.length > 60 ||
    typeof category !== "string" || category.length > 120 || typeof page !== "string" ||
    !/^[1-9]\d{0,4}$/.test(page) || [q, region, category].some(value => value.includes("\0")) ||
    typeof level !== "string" || (level !== "" && !Object.hasOwn(policyIssuerLabels, level)) ||
    typeof effect !== "string" || !Object.hasOwn(policyEffectLabels, effect)) return null;
  const terms = q.normalize("NFKC").trim().split(/\s+/u).filter(Boolean);
  if (terms.length > 20) return null;
  const { rows: [result] } = await pool.query<Omit<PolicySearch, "items" | "page_size"> & { items: VersionRow[] }>(
    searchSql, [region, category, terms, (Number(page) - 1) * pageSize, pageSize, level, effect, day]);
  return { ...result, items: result.items.map(policyItem), page_size: pageSize };
}

async function publicAssessment(pool: Pool, facts: PolicyAssessment | null): Promise<PolicyDetail["assessment"]> {
  if (!facts) return null;
  const ids = [facts.forwarded_from?.version_id, ...facts.partial_expiries.map(entry => entry.subsequent.version_id)].filter(Boolean);
  const paths = new Map<string, string>();
  if (ids.length) {
    const { rows } = await pool.query<Pick<PolicyListItem, "id" | "policy_id">>(
      "SELECT id,policy_id FROM orth_catalog.policy_version_v1 WHERE id = ANY($1::uuid[])", [ids]);
    for (const row of rows) paths.set(row.id, policyVersionUrl(row));
  }
  const reference = (entry: PolicyReference) => ({ ...entry, path: entry.version_id ? paths.get(entry.version_id) ?? null : null });
  return {
    ...facts,
    forwarded_from: facts.forwarded_from && reference(facts.forwarded_from),
    partial_expiries: facts.partial_expiries.map(entry => ({ ...entry, subsequent: reference(entry.subsequent) }))
  };
}

async function detail(pool: Pool, policyId: string, versionId: string | undefined, day: string): Promise<PolicyDetail | null> {
  const { rows: [row] } = await pool.query<DetailRow>(`
    WITH versions AS (
      SELECT * FROM orth_catalog.policy_version_v1 WHERE policy_id = $1
    )
    SELECT v.id,v.policy_id,v.version_label,v.metadata,v.paragraphs,facts,${effectColumns("$3::text")},
      ${applicableCategories} AS applicable_categories,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id',a.id,'name',a.name,'url',a.url,
        'downloadable',a.downloadable) ORDER BY a.position)
        FROM orth_catalog.policy_attachment_v1 a WHERE a.version_id = v.id), '[]') attachments,
      (SELECT jsonb_agg(jsonb_build_object('id',h.id,'version_label',h.version_label,
        'published_date',h.metadata->>'published_date') ORDER BY h.published_date DESC,h.sequence DESC) FROM versions h) versions
    FROM versions v LEFT JOIN orth_catalog.policy_assessment_v1 a ON a.version_id = v.id
    WHERE ($2::uuid IS NULL OR v.id = $2) ORDER BY v.published_date DESC,v.sequence DESC LIMIT 1
  `, [policyId, versionId ?? null, day]);
  if (!row) return null;
  const { facts, paragraphs, attachments, versions, ...item } = row;
  return { ...policyItem(item), paragraphs, attachments, versions, assessment: await publicAssessment(pool, facts), as_of: day };
}

export function createPolicyLibraryRouter(pool: Pool, now: () => Date = () => new Date()) {
  const router = express.Router();
  for (const param of ["policyId", "versionId", "fileId"]) {
    router.param(param, (_req, res, next, id: string) => {
      if (dossierId.test(id)) next();
      else res.sendStatus(404);
    });
  }
  router.get("/policies", (_req, res) => { webShell(res, "政策文件", "policies"); });
  router.get(["/policies/:policyId", "/policies/:policyId/versions/:versionId"], async (req, res) => {
    const { policyId, versionId } = req.params;
    const exists = await pool.query(`
      SELECT 1 FROM orth_catalog.policy_version_v1 WHERE policy_id = $1 AND ($2::uuid IS NULL OR id = $2) LIMIT 1`,
    [policyId, versionId ?? null]);
    if (!exists.rowCount) {
      res.status(404).set("Content-Security-Policy", pageCsp).send(publicPage("政策暂不可读", `
        <h1>政策暂不可读</h1>
        <p class="state state-info" role="status">政策已撤回或暂不可读。</p>
        <p><a href="/policies">返回政策列表</a></p>
      `));
      return;
    }
    webShell(res, "政策正文", "policies");
  });
  router.get("/api/v1/policies", async (req, res) => {
    const result = await search(pool, req.query, beijingQueryDay(now()));
    if (result) res.json(result);
    else res.status(400).json({ error: "invalid_policy_search" });
  });
  router.get(["/api/v1/policies/:policyId", "/api/v1/policies/:policyId/versions/:versionId"], async (req, res) => {
    const { policyId, versionId } = req.params;
    const result = typeof policyId === "string" && (versionId === undefined || typeof versionId === "string")
      ? await detail(pool, policyId, versionId, beijingQueryDay(now())) : null;
    if (result) res.json(result);
    else res.sendStatus(404);
  });
  router.get("/api/v1/policies/:policyId/versions/:versionId/markdown", async (req, res) => {
    const { rows: [row] } = await pool.query<{ markdown: string; title: string }>(`
      SELECT markdown,metadata->>'title' AS title FROM orth_catalog.policy_version_v1 WHERE policy_id = $1 AND id = $2`,
    [req.params.policyId, req.params.versionId]);
    if (!row) { res.sendStatus(404); return; }
    const name = Array.from(row.title.replace(/[\\/:*?"<>|]/g, "_")).slice(0, 80).join("") + ".md";
    sendDossierFile(res, { name, mime: "text/markdown; charset=utf-8", content: Buffer.from(row.markdown) });
  });
  router.get("/api/v1/policies/:policyId/versions/:versionId/attachments/:fileId", async (req, res) => {
    const { rows: [file] } = await pool.query<{ name: string; content: Buffer }>(
      "SELECT * FROM orth_catalog.policy_file($1,$2,$3)", [req.params.policyId, req.params.versionId, req.params.fileId]);
    if (file) sendDossierFile(res, { ...file, mime: "application/octet-stream" });
    else res.sendStatus(404);
  });
  return router;
}
