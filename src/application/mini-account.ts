import express from "express";
import type { Request } from "express";
import type { Pool } from "pg";
import type { WebAccount } from "../../contracts/web-account-v1.d.ts";
import { accountTokenDigest, newAccountToken, opaqueTokenDigest } from "./account-key.ts";
import type { MiniWechat } from "./mini-wechat.ts";
import { accountAccess, guestLimits } from "./web-access.ts";

const bindingSeconds = 300;

export function miniBearer(req: Request) {
  const authorization = req.get("Authorization");
  if (authorization === undefined) return undefined;
  return opaqueTokenDigest(/^Bearer (\S+)$/.exec(authorization)?.[1]);
}

export async function readMiniSession(pool: Pool, appId: string, digest: Buffer | null) {
  if (!digest) return null;
  const { rows: [account] } = await pool.query<WebAccount>(`
    SELECT account.account_id AS id, account.display_name
    FROM orth_app.mini_session session
    JOIN orth_app.mini_wechat_identity identity USING (app_id,open_id_digest)
    JOIN orth_app.account USING (account_id)
    WHERE session.app_id=$1 AND session.token_digest=$2 AND session.expires_at>clock_timestamp()
  `, [appId, digest]);
  return account ?? null;
}

export async function miniBindingEligible(pool: Pool, accountId: string) {
  const result = await pool.query("SELECT 1 FROM orth_app.verified_email WHERE account_id=$1", [accountId]);
  return result.rowCount === 1;
}

export async function createMiniBinding(pool: Pool, appId: string, session: Buffer) {
  const code = newAccountToken();
  const { rowCount } = await pool.query(`
    INSERT INTO orth_app.mini_binding_code (web_session_digest,code_digest,app_id,expires_at)
    SELECT token_digest,$2,$3,least(expires_at,clock_timestamp()+make_interval(secs=>$4))
    FROM orth_app.web_session JOIN orth_app.verified_email USING (account_id)
    WHERE token_digest=$1 AND expires_at>clock_timestamp()
    ON CONFLICT (web_session_digest) DO UPDATE SET code_digest=excluded.code_digest,
      app_id=excluded.app_id, expires_at=excluded.expires_at
  `, [session, accountTokenDigest(code), appId, bindingSeconds]);
  return rowCount === 1 ? { code, expires_in: bindingSeconds } : null;
}

export const miniGuestHeader = "X-Orth-Mini-Guest";
export const miniClientHeader = "X-Orth-Mini-Client";

export function createMiniAccountRouter(pool: Pool, gated: boolean, seconds: number, wechat?: MiniWechat) {
  const router = express.Router();
  router.use((_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
  router.get("/session", async (req, res) => {
    const digest = miniBearer(req);
    const account = wechat && digest !== undefined ? await readMiniSession(pool, wechat.appId, digest) : null;
    if (digest !== undefined && !account) {
      res.status(401).json({ error: "session_expired" });
      return;
    }
    const access = gated ? { ...await accountAccess(pool, account?.id), guest_limits: await guestLimits(pool) } : null;
    const guestToken = gated && !account && !opaqueTokenDigest(req.get(miniGuestHeader)) ? newAccountToken() : undefined;
    res.json({ enabled: !!wechat, account, access, guest_token: guestToken });
  });

  router.post("/session", express.json({ limit: "2kb" }), async (req, res) => {
    if (!wechat) { res.status(503).json({ error: "mini_login_disabled" }); return; }
    const body = req.body;
    if (!body || typeof body.code !== "string" || !/^[!-~]{1,256}$/.test(body.code) ||
        Object.keys(body).some(key => key !== "code" && key !== "binding_code") ||
        (Object.hasOwn(body, "binding_code") && !opaqueTokenDigest(body.binding_code))) {
      res.status(400).json({ error: "invalid_request" });
      return;
    }
    let openId: string | null;
    try {
      openId = await wechat.exchangeCode(body.code);
    } catch {
      // Fetch errors may contain the provider request URL and AppSecret.
      res.status(503).json({ error: "wechat_unavailable" });
      return;
    }
    if (!openId) { res.status(401).json({ error: "invalid_wechat_code" }); return; }

    const identity = accountTokenDigest(openId);
    const binding = opaqueTokenDigest(body.binding_code);
    const token = newAccountToken();
    const connection = await pool.connect();
    try {
      await connection.query("BEGIN");
      if (binding) {
        const { rowCount } = await connection.query(`
          WITH consumed AS (
            DELETE FROM orth_app.mini_binding_code code
            USING orth_app.web_session session, orth_app.verified_email email
            WHERE code.web_session_digest=session.token_digest AND email.account_id=session.account_id
              AND code.code_digest=$1 AND code.app_id=$2
              AND code.expires_at>clock_timestamp() AND session.expires_at>clock_timestamp()
            RETURNING session.account_id
          )
          INSERT INTO orth_app.mini_wechat_identity (app_id,open_id_digest,account_id)
          SELECT $2,$3,account_id FROM consumed
          ON CONFLICT DO NOTHING
        `, [binding, wechat.appId, identity]);
        if (rowCount !== 1) {
          await connection.query("COMMIT");
          res.status(409).json({ error: "binding_unavailable" });
          return;
        }
      }
      const { rowCount } = await connection.query(`
        INSERT INTO orth_app.mini_session (token_digest,app_id,open_id_digest,expires_at)
        SELECT $1,app_id,open_id_digest,clock_timestamp()+make_interval(secs=>$4)
        FROM orth_app.mini_wechat_identity WHERE app_id=$2 AND open_id_digest=$3
      `, [accountTokenDigest(token), wechat.appId, identity, seconds]);
      if (!rowCount) {
        await connection.query("ROLLBACK");
        res.status(409).json({ error: "binding_required" });
        return;
      }
      await connection.query(`DELETE FROM orth_app.mini_session WHERE expires_at<=statement_timestamp()
        OR (token_digest=$1 AND app_id=$2 AND open_id_digest=$3)`, [miniBearer(req) ?? null, wechat.appId, identity]);
      await connection.query("COMMIT");
    } catch (error) {
      await connection.query("ROLLBACK");
      throw error;
    } finally {
      connection.release();
    }
    res.json({ token, expires_in: seconds });
  });

  router.delete("/session", async (req, res) => {
    const digest = miniBearer(req);
    if (wechat && digest) await pool.query("DELETE FROM orth_app.mini_session WHERE app_id=$1 AND token_digest=$2", [wechat.appId, digest]);
    res.sendStatus(204);
  });
  router.use(((error, _req, res, _next) => {
    if (error.status === 400 || error.status === 413 || error.status === 415) {
      res.status(error.status).json({ error: "invalid_request" });
    } else {
      console.error("Mini Program account request failed");
      res.status(500).json({ error: "account_unavailable" });
    }
  }) satisfies express.ErrorRequestHandler);
  return router;
}
