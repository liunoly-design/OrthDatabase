import express from "express";
import type { CookieOptions } from "express";
import type { Pool } from "pg";
import type { WebAccount } from "../../contracts/web-account-v1.d.ts";
import { accountTokenDigest, displayName, newAccountToken, opaqueTokenDigest, sessionTokenDigest, validWebKey } from "./account-key.ts";
import { createMiniAccountRouter, createMiniBinding, miniBearer, miniBindingEligible, miniClientHeader, miniGuestHeader, readMiniSession } from "./mini-account.ts";
import type { MiniWechat } from "./mini-wechat.ts";
import { createPolicyFavoritesRouter } from "./policy-favorites.ts";
import { webShell } from "./catalog-web.ts";
import { normalizeAccountEmail } from "./account-email-address.ts";
import { accountAuthPage } from "./account-auth-page.ts";
import { accountReturnPath } from "./account-return-path.ts";
import { pageCsp } from "./page.ts";
import { createWebEmailAuth, type WebEmailAuthOptions } from "./web-email-auth.ts";
import { accountAccess, createWebAccessAdminRouter, denyFeature, featureForPath, guestLimits } from "./web-access.ts";
import { denyGuest, guestArchiveDestination, guestPaginationRequested, guestSearchDestination, identifyWebGuest, isWebGuest } from "./web-guest-access.ts";

export interface WebAccountOptions {
  origin?: string;
  sessionSeconds?: number;
  emailAuth?: WebEmailAuthOptions;
  miniWechat?: MiniWechat;
}

const sessionPath = "/api/v1/account";
const readMethods = new Set(["GET", "HEAD", "OPTIONS"]);
const parseJson = express.json({ limit: "2kb" });
// Verification can carry a 4096-character return path, including UTF-8 filters.
const parseVerificationJson = express.json({ limit: "16kb" });

export function createWebAccountRouter(pool: Pool, options: WebAccountOptions) {
  const origin = options.origin ? URL.parse(options.origin) : null;
  const secure = origin?.protocol === "https:";
  const loopback = origin?.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(origin.hostname);
  if (options.origin && (origin?.origin !== options.origin || (!secure && !loopback))) {
    throw new Error("ORTH_WEB_ACCOUNT_ORIGIN must be an HTTPS origin or a loopback HTTP origin, without a path or trailing slash");
  }
  const seconds = options.sessionSeconds ?? 28800;
  if (!Number.isInteger(seconds) || seconds < 60 || seconds > 86400) {
    throw new Error("ORTH_WEB_SESSION_SECONDS must be an integer from 60 to 86400");
  }

  const cookieName = secure ? "__Host-orth_web_session" : "orth_web_session";
  const cookie: CookieOptions = { path: "/", httpOnly: true, secure, sameSite: "lax" };
  if (options.emailAuth && !origin) {
    throw new Error("ORTH_WEB_ACCOUNT_ORIGIN is required when Web email verification is configured");
  }
  const miniWechat = options.miniWechat;
  if (miniWechat && !origin) throw new Error("ORTH_WEB_ACCOUNT_ORIGIN is required for Mini Program login");
  const emailAuth = options.emailAuth ? createWebEmailAuth(pool, options.emailAuth) : undefined;
  const router = express.Router();
  const api = express.Router();
  router.use("/api/v1/mini", createMiniAccountRouter(pool, !!origin, seconds, miniWechat));

  function establishCookie(res: express.Response, token: string) {
    res.cookie(cookieName, token, cookie);
    if (!secure) res.clearCookie(cookieName, { ...cookie, path: sessionPath });
    return res;
  }

  router.use(async (req, res, next) => {
    if (!origin) { next(); return; }
    const path = req.path.toLowerCase().replace(/\/+$/, "") || "/";
    const feature = featureForPath(path);
    const miniRead = readMethods.has(req.method) && req.get(miniClientHeader) === "1" &&
      /^\/api\/v1\/(?:catalog|prices)(?:\/|$)/.test(path);
    if (!feature && !["/", "/account", "/account/access", "/login", "/register", "/feedback"].includes(path)) {
      next();
      return;
    }
    const bearer = miniRead ? miniBearer(req) : undefined;
    const miniAccount = miniWechat && bearer !== undefined ? await readMiniSession(pool, miniWechat.appId, bearer) : null;
    if (bearer !== undefined && !miniAccount) {
      res.set("Cache-Control", "no-store").status(401).json({ error: "session_expired" });
      return;
    }
    const readAccess = async () => accountAccess(pool, miniRead
      ? miniAccount?.id : (await readSession(req.get("Cookie")))?.account?.id);
    const access = await readAccess();
    res.set("Cache-Control", "private, no-store");
    res.locals.webAccess = access;
    if (isWebGuest(res) && (req.method === "GET" || req.method === "HEAD")) {
      if (miniRead) {
        res.locals.webGuestDigest = opaqueTokenDigest(req.get(miniGuestHeader)) ?? undefined;
      } else if (path === "/" || feature === "catalog" || feature === "price_history") identifyWebGuest(req, res, secure);
      const destination = guestSearchDestination(path, req.query);
      if ((destination || path === "/" || path === "/catalog/search" || path === "/api/v1/catalog/search") &&
          guestPaginationRequested(req.query)) {
        denyGuest(req, res, "guest_pagination");
        return;
      }
      const continuation = destination ?? guestArchiveDestination(req);
      if (continuation) {
        res.redirect(307, continuation);
        return;
      }
    }
    if (path === "/account/access" && !access.admin ||
        (feature && !access.permissions?.[feature] && (feature !== "catalog" || !!access.group)) ||
        (feature === "price_history" && !access.permissions?.catalog) ||
        (path.startsWith("/api/v1/analysis/") && path !== "/api/v1/analysis/agent/questions" && !access.permissions?.policies)) {
      denyFeature(res, req.originalUrl, !!access.group);
      return;
    }
    if (feature === "analysis") res.locals.readWebAccess = readAccess;
    next();
  });

  router.get("/account", (_req, res) => { webShell(res, "用户中心", "account"); });
  router.get("/account/access", (req, res) => {
    if (!res.locals.webAccess?.admin) denyFeature(res, req.originalUrl, false);
    else webShell(res, "应用权限管理", "access");
  });
  for (const intent of ["register", "login"] as const) {
    router.get("/" + intent, (req, res) => {
      const next = accountReturnPath(req.query.next) ?? "/account";
      res.set({ "Content-Security-Policy": pageCsp, "Referrer-Policy": "no-referrer" });
      res.send(accountAuthPage(intent, next, emailAuth !== undefined, res.locals.webAccess?.permissions));
    });
  }
  router.use(sessionPath, api);
  api.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (readMethods.has(req.method)) next();
    else if (!origin) res.status(503).json({ error: "login_disabled" });
    else if (req.get("Origin") !== origin.origin) res.status(403).json({ error: "invalid_origin" });
    else next();
  });

  async function readSession(cookieHeader: string | undefined) {
    const digest = sessionTokenDigest(cookieHeader, cookieName);
    if (!origin || digest === undefined) return { enabled: !!origin, account: null } as const;
    const { rows: [account] } = digest ? await pool.query<WebAccount>(`
      SELECT a.account_id AS id,a.display_name
      FROM orth_app.web_session s JOIN orth_app.account a USING (account_id)
      WHERE s.token_digest = $1 AND s.expires_at > clock_timestamp()
    `, [digest]) : { rows: [] };
    return account ? { enabled: true, account } : null;
  }

  api.get("/session", async (req, res) => {
    const session = await readSession(req.get("Cookie"));
    if (session) res.json(session);
    else res.status(401).json({ error: "session_expired" });
  });

  api.get("/access", async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    const session = await readSession(req.get("Cookie"));
    const access = await accountAccess(pool, session?.account?.id);
    res.json({ ...access, guest_limits: await guestLimits(pool) });
  });

  api.get("/mini-binding", async (req, res) => {
    const session = await readSession(req.get("Cookie"));
    res.json({ enabled: !!miniWechat, eligible: !!miniWechat && !!session?.account &&
      await miniBindingEligible(pool, session.account.id) });
  });

  api.post("/mini-binding", async (req, res) => {
    if (!miniWechat) { res.status(503).json({ error: "mini_login_disabled" }); return; }
    const digest = sessionTokenDigest(req.get("Cookie"), cookieName);
    if (!digest || !(await readSession(req.get("Cookie")))?.account) {
      res.status(401).json({ error: "login_required" });
      return;
    }
    const binding = await createMiniBinding(pool, miniWechat.appId, digest);
    if (binding) res.status(201).json(binding);
    else res.status(403).json({ error: "verified_email_required" });
  });

  api.use("/admin", async (req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    const session = await readSession(req.get("Cookie"));
    if (!session?.account) {
      res.status(401).json({ error: session === null ? "session_expired" : "login_required" });
      return;
    }
    if (!(await accountAccess(pool, session.account.id)).admin) {
      res.status(403).json({ error: "admin_required" });
      return;
    }
    res.locals.webAccessDigest = sessionTokenDigest(req.get("Cookie"), cookieName);
    next();
  }, createWebAccessAdminRouter(pool));

  api.post("/session", parseJson, async (req, res) => {
    const key: unknown = req.body?.key;
    if (!validWebKey(key)) {
      res.status(401).json({ error: "invalid_key" });
      return;
    }
    const previous = sessionTokenDigest(req.get("Cookie"), cookieName);
    const token = newAccountToken();
    const { rows: [account] } = await pool.query(`
      WITH authorized AS MATERIALIZED (
        SELECT a.account_id,a.display_name FROM orth_app.web_key k
        JOIN orth_app.account a USING (account_id) WHERE k.key_digest = $1
      ), revoked AS (
        DELETE FROM orth_app.web_session WHERE EXISTS (SELECT 1 FROM authorized)
          AND (token_digest = $2 OR expires_at <= statement_timestamp())
      ), created AS (
        INSERT INTO orth_app.web_session(account_id,token_digest,expires_at)
        SELECT account_id,$3,clock_timestamp() + make_interval(secs => $4)
        FROM authorized RETURNING account_id
      )
      SELECT account_id AS id,display_name FROM created JOIN authorized USING (account_id)
    `, [accountTokenDigest(key), previous ?? null, accountTokenDigest(token), seconds]);
    if (account) establishCookie(res, token).json({ enabled: true, account });
    else res.status(401).json({ error: "invalid_key" });
  });

  const email = express.Router();
  api.use("/email", email);
  email.use((_req, res, next) => {
    res.set("Referrer-Policy", "no-referrer");
    if (emailAuth) next();
    else res.status(503).json({ error: "email_auth_disabled" });
  });
  email.post("/request", parseJson);
  email.post("/verify", parseVerificationJson);
  email.post(["/request", "/verify"], (req, res, next) => {
    const address = normalizeAccountEmail(req.body?.email);
    const intent: unknown = req.body?.intent;
    if (!address) res.status(400).json({ error: "invalid_email" });
    else if (intent !== "register" && intent !== "login") res.status(400).json({ error: "invalid_intent" });
    else {
      res.locals.email = address;
      res.locals.intent = intent;
      next();
    }
  });
  email.post("/request", async (req, res) => {
    const outcome = await emailAuth!.requestCode(res.locals.email, res.locals.intent, req.ip ?? "unknown");
    if (outcome.result === "sent") res.status(202).json({ sent: true });
    else if (outcome.result === "rate_limited") {
      res.set("Retry-After", String(outcome.retrySeconds)).status(429).json({ error: outcome.result });
    } else res.status(503).json({ error: outcome.result });
  });
  email.post("/verify", async (req, res) => {
    const code: unknown = req.body?.code;
    if (typeof code !== "string" || !/^[0-9]{6}$/.test(code)) {
      res.status(400).json({ error: "invalid_code" });
      return;
    }
    const next = req.body.next === undefined ? "/account" : accountReturnPath(req.body.next);
    if (!next) {
      res.status(400).json({ error: "invalid_return_path" });
      return;
    }
    const token = newAccountToken();
    const previous = sessionTokenDigest(req.get("Cookie"), cookieName) ?? null;
    const outcome = await emailAuth!.verifyCode(res.locals.email, res.locals.intent, code, { token, previous, seconds });
    switch (outcome.result) {
      case "verified":
        establishCookie(res, token).json({ enabled: true, account: outcome.account, next });
        break;
      case "email_not_registered":
      case "email_already_registered":
      case "code_used":
        res.status(409).json({ error: outcome.result });
        break;
      case "attempt_limit":
        res.status(429).json({ error: outcome.result });
        break;
      default:
        res.status(401).json({ error: outcome.result });
    }
  });

  api.delete("/session", async (req, res) => {
    const digest = sessionTokenDigest(req.get("Cookie"), cookieName);
    if (digest) await pool.query("DELETE FROM orth_app.web_session WHERE token_digest = $1", [digest]);
    res.clearCookie(cookieName, cookie);
    if (!secure) res.clearCookie(cookieName, { ...cookie, path: sessionPath });
    res.sendStatus(204);
  });

  api.use(["/profile", "/favorites"], async (req, res, next) => {
    const session = await readSession(req.get("Cookie"));
    if (!session) res.status(401).json({ error: "session_expired" });
    else if (!session.enabled) res.status(503).json({ error: "login_disabled" });
    else if (!session.account) res.status(401).json({ error: "login_required" });
    else {
      res.locals.account = session.account;
      next();
    }
  });

  api.patch("/profile", parseJson, async (req, res) => {
    const name = displayName(req.body?.display_name);
    if (!name || Object.keys(req.body).length !== 1) {
      res.status(400).json({ error: "invalid_display_name" });
      return;
    }
    const account: WebAccount = res.locals.account;
    const { rows: [updated] } = await pool.query<WebAccount>(`
      UPDATE orth_app.account SET display_name = $2 WHERE account_id = $1
      RETURNING account_id AS id,display_name
    `, [account.id, name]);
    if (updated) res.json(updated);
    else res.status(401).json({ error: "session_expired" });
  });

  api.use("/favorites", async (req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    const access = await accountAccess(pool, (res.locals.account as WebAccount).id);
    if (access.permissions?.policies) next();
    else denyFeature(res, req.originalUrl, true);
  }, createPolicyFavoritesRouter(pool));

  api.use(((error, _req, res, _next) => {
    if (error.status === 400 || error.status === 413 || error.status === 415) {
      res.status(error.status).json({ error: "invalid_request" });
      return;
    }
    console.error("Web account request failed");
    res.status(500).json({ error: "account_unavailable" });
  }) satisfies express.ErrorRequestHandler);
  return router;
}
