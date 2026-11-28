import express from "express";
import type { Pool } from "pg";
import type { PolicyDetail, PolicyListItem, PolicyMetadata, PolicySearch } from "../../contracts/policy-library-v1.d.ts";
import { dossierId, sendDossierFile } from "../dossier-file.ts";
import { pageCsp, publicPage } from "./page.ts";
import { webShell } from "./catalog-web.ts";

const pageSize = 24;
type VersionRow = Pick<PolicyListItem, "id" | "policy_id" | "version_label" | "applicable_categories"> & { metadata: PolicyMetadata };
type DetailRow = VersionRow & Pick<PolicyDetail, "paragraphs" | "attachments" | "versions">;

function policyItem({ metadata, id, policy_id, version_label, applicable_categories }: VersionRow): PolicyListItem {
  return { ...metadata, id, policy_id, version_label, applicable_categories };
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
    SELECT latest.*, ${applicableCategories} AS applicable_categories FROM latest
  ), matches AS MATERIALIZED (
    SELECT id,policy_id,version_label,metadata,applicable_categories FROM scoped
      WHERE ($1 = '' OR metadata->>'region' = $1)
        AND ($2 = '' OR $2 = ANY(applicable_categories))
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

async function search(pool: Pool, query: { [key: string]: unknown }) {
  const { q = "", region = "", category = "", page = "1" } = query;
  if (typeof q !== "string" || q.length > 200 || typeof region !== "string" || region.length > 60 ||
    typeof category !== "string" || category.length > 120 || typeof page !== "string" ||
    !/^[1-9]\d{0,4}$/.test(page) || [q, region, category].some(value => value.includes("\0"))) return null;
  const terms = q.normalize("NFKC").trim().split(/\s+/u).filter(Boolean);
  if (terms.length > 20) return null;
  const { rows: [result] } = await pool.query<Omit<PolicySearch, "items" | "page_size"> & { items: VersionRow[] }>(
    searchSql, [region, category, terms, (Number(page) - 1) * pageSize, pageSize]);
  return { ...result, items: result.items.map(policyItem), page_size: pageSize };
}

async function detail(pool: Pool, policyId: string, versionId?: string) {
  const { rows: [row] } = await pool.query<DetailRow>(`
    WITH versions AS (
      SELECT * FROM orth_catalog.policy_version_v1 WHERE policy_id = $1
    )
    SELECT v.id,v.policy_id,v.version_label,v.metadata,v.paragraphs,
      ${applicableCategories} AS applicable_categories,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id',a.id,'name',a.name,'url',a.url,
        'downloadable',a.downloadable) ORDER BY a.position)
        FROM orth_catalog.policy_attachment_v1 a WHERE a.version_id = v.id), '[]') attachments,
      (SELECT jsonb_agg(jsonb_build_object('id',h.id,'version_label',h.version_label,
        'published_date',h.metadata->>'published_date') ORDER BY h.published_date DESC,h.sequence DESC) FROM versions h) versions
      FROM versions v WHERE ($2::uuid IS NULL OR v.id = $2) ORDER BY v.published_date DESC,v.sequence DESC LIMIT 1
  `, [policyId, versionId ?? null]);
  return row ? { ...policyItem(row), paragraphs: row.paragraphs, attachments: row.attachments, versions: row.versions } : null;
}

export function createPolicyLibraryRouter(pool: Pool) {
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
    const result = await search(pool, req.query);
    if (result) res.json(result);
    else res.status(400).json({ error: "invalid_policy_search" });
  });
  router.get(["/api/v1/policies/:policyId", "/api/v1/policies/:policyId/versions/:versionId"], async (req, res) => {
    const { policyId, versionId } = req.params;
    const result = typeof policyId === "string" && (versionId === undefined || typeof versionId === "string")
      ? await detail(pool, policyId, versionId) : null;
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
