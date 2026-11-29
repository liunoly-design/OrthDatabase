import express from "express";
import type { Response } from "express";
import type { Pool } from "pg";
import type { WebAccess, WebAccessAdminPanel, WebFeature, WebGuestLimits } from "../../contracts/web-access-v1.d.ts";
import { dossierId } from "../dossier-file.ts";
import { displayName } from "./account-key.ts";
import { accountReturnSuffix } from "./account-return-path.ts";
import { pageCsp, publicPage, siteHeaderWithAccountReturn } from "./page.ts";
import { webFeatureLabels } from "../web-access-labels.ts";

export type CurrentWebAccess = Omit<WebAccess, "guest_limits">;
const visitor: CurrentWebAccess = { group: null, permissions: null, admin: false };
export const webAccessPageSize = 50;
const features = Object.keys(webFeatureLabels) as WebFeature[];

export async function accountAccess(pool: Pool, accountId?: string): Promise<CurrentWebAccess> {
  if (!accountId) return visitor;
  const { rows: [access] } = await pool.query<CurrentWebAccess>(`
    SELECT jsonb_build_object('id',group_id,'name',group_name) AS "group", permissions, admin
    FROM orth_app.web_access_account_v1 WHERE id = $1
  `, [accountId]);
  return access ?? visitor;
}

export async function guestLimits(pool: Pool) {
  const { rows: [limits] } = await pool.query<WebGuestLimits>("SELECT page_size,archive_limit FROM orth_app.web_guest_limits");
  return limits;
}

export function canReadPriceHistory(res: Response) {
  const access: CurrentWebAccess | undefined = res.locals.webAccess;
  return access === undefined || !!(access.permissions?.catalog && access.permissions?.price_history);
}

export function featureForPath(path: string): WebFeature | undefined {
  const under = (...prefixes: string[]) => prefixes.some(prefix => path === prefix || path.startsWith(prefix + "/"));
  if (under("/topics", "/procurement", "/api/v1/procurement")) return "procurement";
  if (under("/policies", "/api/v1/policies")) return "policies";
  if (under("/analysis", "/api/v1/analysis")) return "analysis";
  if (under("/catalog/provincial-prices/compare", "/api/v1/catalog/provincial-prices/compare")) return "price_history";
  if (path === "/catalog/quotes" || path === "/api/v1/prices" ||
      /^\/api\/v1\/catalog\/archive\/[^/]+\/[^/]+\/[^/]+\/price-history$/.test(path) ||
      under("/catalog/systems", "/catalog/products", "/api/v1/catalog/systems",
        "/api/v1/catalog/products", "/catalog/prices", "/api/v1/catalog/prices", "/api/v1/specifications/lookup")) return "price_history";
  if (under("/catalog", "/prices", "/api/v1/catalog", "/api/v1/prices", "/api/v1/specifications")) return "catalog";
}

export function denyFeature(res: Response, url: string, authenticated: boolean) {
  if (url.toLowerCase().startsWith("/api/")) {
    res.status(authenticated ? 403 : 401).json({ error: authenticated ? "feature_forbidden" : "login_required" });
  } else if (!authenticated) {
    res.redirect(303, "/login" + accountReturnSuffix(url));
  } else {
    res.set("Content-Security-Policy", pageCsp).status(403).send(publicPage("当前账号暂无访问权限",
      '<h1>当前账号暂无访问权限</h1><p>请联系应用管理员调整用户组权限。</p><p><a href="/">返回首页</a></p>',
      undefined, siteHeaderWithAccountReturn(undefined, res.locals.webAccess?.permissions)));
  }
}

function groupSettings(body: object | null | undefined) {
  if (!body || !("name" in body) || !("permissions" in body)) return null;
  const name = displayName(body.name);
  const { permissions } = body;
  if (!name || !permissions || typeof permissions !== "object" ||
      Object.keys(permissions).length !== features.length ||
      !features.every(feature => Object.hasOwn(permissions, feature) && typeof Reflect.get(permissions, feature) === "boolean")) return null;
  return { name, permissions };
}

export function createWebAccessAdminRouter(pool: Pool) {
  const router = express.Router();
  const json = express.json({ limit: "4kb" });

  router.get("/", async (req, res) => {
    const { q = "", page = "1", audit_page: auditPage = "1" } = req.query;
    if (typeof q !== "string" || q.length > 100 || typeof page !== "string" || typeof auditPage !== "string" ||
        !/^[1-9]\d{0,5}$/.test(page) || !/^[1-9]\d{0,5}$/.test(auditPage)) {
      res.status(400).json({ error: "invalid_access_config" });
      return;
    }
    const { rows: [panel] } = await pool.query<Omit<WebAccessAdminPanel, "page_size">>(`
      WITH matching AS (
        SELECT id, display_name, group_id, admin FROM orth_app.web_access_account_v1
        WHERE $1 = '' OR strpos(lower(display_name),lower($1)) > 0 OR starts_with(id::text, lower($1))
      ), accounts AS (
        SELECT * FROM matching ORDER BY display_name,id LIMIT $2 OFFSET $3
      ), audit AS (
        SELECT id::text,changed_at,actor_id,actor_name,action,target_id,before,after
        FROM orth_app.web_access_audit ORDER BY id DESC LIMIT $2 OFFSET $4
      )
      SELECT (SELECT jsonb_agg(to_jsonb(g) ORDER BY is_default DESC,name,id) FROM orth_app.web_access_group AS g) AS groups,
        coalesce((SELECT jsonb_agg(to_jsonb(a) ORDER BY display_name,id) FROM accounts AS a),'[]') AS accounts,
        (SELECT count(*)::integer FROM matching) AS accounts_total,
        (SELECT to_jsonb(limits) - 'singleton' FROM orth_app.web_guest_limits AS limits) AS guest_limits,
        coalesce((SELECT jsonb_agg(to_jsonb(entry) ORDER BY id::bigint DESC) FROM audit AS entry),'[]') AS audit,
        (SELECT count(*)::integer FROM orth_app.web_access_audit) AS audit_total
    `, [q.trim(), webAccessPageSize, (Number(page) - 1) * webAccessPageSize, (Number(auditPage) - 1) * webAccessPageSize]);
    res.json({ ...panel, page_size: webAccessPageSize });
  });

  async function change(res: Response, update: object, created = false) {
    const { rows: [{ outcome }] } = await pool.query<{ outcome: { status: string; value?: object } }>(
      "SELECT orth_app.change_web_access($1,$2::jsonb) AS outcome", [res.locals.webAccessDigest, JSON.stringify(update)]
    );
    if (outcome.status === "ok") {
      if (created) res.status(201).json(outcome.value);
      else res.sendStatus(204);
    } else if (outcome.status === "not_found") res.status(404).json({ error: "access_target_missing" });
    else if (outcome.status === "conflict") res.status(409).json({ error: "duplicate_group_name" });
    else res.status(403).json({ error: "admin_required" });
  }

  router.post("/groups", json, async (req, res) => {
    const settings = groupSettings(req.body);
    if (settings) await change(res, { action: "group_create", ...settings }, true);
    else res.status(400).json({ error: "invalid_access_config" });
  });
  router.put("/groups/:id", json, async (req, res) => {
    const settings = groupSettings(req.body);
    if (dossierId.test(req.params.id) && settings) await change(res, { action: "group_update", id: req.params.id, ...settings });
    else res.status(400).json({ error: "invalid_access_config" });
  });
  router.put("/accounts/:id", json, async (req, res) => {
    const group_id: unknown = req.body?.group_id;
    if (dossierId.test(req.params.id) && typeof group_id === "string" && dossierId.test(group_id)) {
      await change(res, { action: "group_member", id: req.params.id, group_id });
    } else res.status(400).json({ error: "invalid_access_config" });
  });
  router.put("/guest-limits", json, async (req, res) => {
    const { page_size, archive_limit } = req.body ?? {};
    if (Number.isInteger(page_size) && page_size >= 1 && page_size <= 100 &&
        Number.isInteger(archive_limit) && archive_limit >= 0 && archive_limit <= 100) {
      await change(res, { action: "guest_limits", page_size, archive_limit });
    } else res.status(400).json({ error: "invalid_access_config" });
  });
  return router;
}
