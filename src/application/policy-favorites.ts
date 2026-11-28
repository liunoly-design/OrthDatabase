import express from "express";
import type { Pool } from "pg";
import type { PolicyFavoritePage, WebAccount } from "../../contracts/web-account-v1.d.ts";
import { dossierId } from "../dossier-file.ts";

const pageSize = 20;

export function createPolicyFavoritesRouter(pool: Pool) {
  const router = express.Router();
  router.param("policyId", (_req, res, next, id: string) => {
    if (dossierId.test(id)) next();
    else res.status(404).json({ error: "policy_unavailable" });
  });

  router.get("/", async (req, res) => {
    const page = req.query.page ?? "1";
    if (typeof page !== "string" || !/^[1-9]\d{0,4}$/.test(page)) {
      res.status(400).json({ error: "invalid_page" });
      return;
    }
    const account: WebAccount = res.locals.account;
    const { rows: [result] } = await pool.query<Omit<PolicyFavoritePage, "page_size">>(`
      WITH saved AS MATERIALIZED (
        SELECT policy_id,saved_at FROM orth_app.policy_favorite WHERE account_id = $1
      ), page AS (
        SELECT policy_id,saved_at FROM saved ORDER BY saved_at DESC,policy_id LIMIT $2 OFFSET $3
      )
      SELECT (SELECT count(*)::integer FROM saved) AS total,
        COALESCE(jsonb_agg(jsonb_build_object('policy_id',page.policy_id,'title',visible.title,
          'state',CASE WHEN visible.id IS NULL THEN 'unavailable' ELSE 'published' END)
          ORDER BY page.saved_at DESC,page.policy_id), '[]') AS items
      FROM page LEFT JOIN LATERAL (
        SELECT id,metadata->>'title' AS title FROM orth_catalog.policy_version_v1
        WHERE policy_id = page.policy_id ORDER BY published_date DESC,sequence DESC LIMIT 1
      ) visible ON true
    `, [account.id, pageSize, (Number(page) - 1) * pageSize]);
    res.json({ ...result, page_size: pageSize });
  });

  router.get("/:policyId", async (req, res) => {
    const account: WebAccount = res.locals.account;
    const { rows: [result] } = await pool.query<{ saved: boolean }>(`
      SELECT EXISTS(SELECT 1 FROM orth_app.policy_favorite WHERE account_id = $1 AND policy_id = $2) AS saved
    `, [account.id, req.params.policyId]);
    res.json(result);
  });

  router.put("/:policyId", async (req, res) => {
    const account: WebAccount = res.locals.account;
    const { rowCount } = await pool.query(`
      WITH available AS MATERIALIZED (
        SELECT policy_id FROM orth_catalog.policy_version_v1 WHERE policy_id = $2 LIMIT 1
      ), saved AS (
        INSERT INTO orth_app.policy_favorite(account_id,policy_id) SELECT $1,policy_id FROM available
        ON CONFLICT (account_id,policy_id) DO NOTHING
      )
      SELECT 1 FROM available
    `, [account.id, req.params.policyId]);
    if (rowCount) res.sendStatus(204);
    else res.status(404).json({ error: "policy_unavailable" });
  });

  router.delete("/:policyId", async (req, res) => {
    const account: WebAccount = res.locals.account;
    await pool.query("DELETE FROM orth_app.policy_favorite WHERE account_id = $1 AND policy_id = $2",
      [account.id, req.params.policyId]);
    res.sendStatus(204);
  });

  return router;
}
