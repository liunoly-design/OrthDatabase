import { createHmac, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { EmailAuthIntent, WebAccount } from "../../contracts/web-account-v1.d.ts";
import { accountTokenDigest } from "./account-key.ts";
import { lockAccountEmail } from "./account-email-address.ts";

export type SendAccountCode = (message: {
  email: string;
  intent: EmailAuthIntent;
  code: string;
  expiresInSeconds: number;
}) => Promise<void>;

export interface WebEmailAuthOptions {
  sendCode: SendAccountCode;
  codeSecret: string;
  codeSeconds?: number;
  resendSeconds?: number;
  windowSeconds?: number;
  maxEmailRequests?: number;
  maxSourceRequests?: number;
  maxAttempts?: number;
}

function integer(value: number | undefined, fallback: number, min: number, max: number, suffix: string) {
  const setting = value ?? fallback;
  if (!Number.isInteger(setting) || setting < min || setting > max) {
    throw new Error(`ORTH_WEB_EMAIL_${suffix} must be an integer from ${min} to ${max}`);
  }
  return setting;
}

async function inTransaction<T>(pool: Pool, action: (client: PoolClient) => Promise<T>) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await action(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

interface CodeRecord {
  id: string;
  code_digest: Buffer;
  used_at: Date | null;
  attempt_count: number;
  expired: boolean;
}

export function createWebEmailAuth(pool: Pool, options: WebEmailAuthOptions) {
  if (Buffer.byteLength(options.codeSecret) < 32) {
    throw new Error("ORTH_WEB_EMAIL_CODE_SECRET must be at least 32 bytes");
  }
  const codeSeconds = integer(options.codeSeconds, 600, 1, 3600, "CODE_SECONDS");
  const windowSeconds = integer(options.windowSeconds, 3600, 1, 86400, "WINDOW_SECONDS");
  const resendSeconds = integer(options.resendSeconds, 60, 0, windowSeconds, "RESEND_SECONDS");
  const maxEmailRequests = integer(options.maxEmailRequests, 5, 1, 20, "MAX_EMAIL_REQUESTS");
  const maxSourceRequests = integer(options.maxSourceRequests, 30, 1, 500, "MAX_SOURCE_REQUESTS");
  const maxAttempts = integer(options.maxAttempts, 5, 1, 10, "MAX_ATTEMPTS");
  const digest = (type: string, value: string) =>
    createHmac("sha256", options.codeSecret).update(type + "\0" + value).digest();
  const codeDigest = (id: string, code: string) => digest("code", id + "\0" + code);

  async function requestCode(email: string, intent: EmailAuthIntent, source: string) {
    const id = randomUUID();
    const code = String(randomInt(1000000)).padStart(6, "0");
    const emailDigest = digest("email", email);
    const sourceDigest = digest("source", source);
    const retrySeconds = await inTransaction(pool, async client => {
      // Lock both rate-limit dimensions before counting and reserving a delivery.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('orth_app.email_source:' || $1, 0))",
        [sourceDigest.toString("hex")]);
      await lockAccountEmail(client, email);
      const { rows: [limit] } = await client.query<{ wait: number }>(`
        WITH timing AS (SELECT clock_timestamp() AS now),
        email_window AS (
          SELECT count(*) AS total, min(created_at) AS earliest, max(created_at) AS latest
          FROM orth_app.email_code, timing
          WHERE email_digest = $1 AND created_at > now - make_interval(secs => $3)
        ), source_window AS (
          SELECT count(*) AS total, min(created_at) AS earliest
          FROM orth_app.email_code, timing
          WHERE source_digest = $2 AND created_at > now - make_interval(secs => $3)
        )
        SELECT ceil(extract(epoch FROM greatest(
          interval '0',
          email_window.latest + make_interval(secs => $4) - now,
          CASE WHEN email_window.total >= $5 THEN email_window.earliest + make_interval(secs => $3) - now END,
          CASE WHEN source_window.total >= $6 THEN source_window.earliest + make_interval(secs => $3) - now END
        )))::integer AS wait FROM timing, email_window, source_window
      `, [emailDigest, sourceDigest, windowSeconds, resendSeconds, maxEmailRequests, maxSourceRequests]);
      if (limit.wait) return limit.wait;
      await client.query(`
        INSERT INTO orth_app.email_code (id, email_digest, source_digest, intent, code_digest)
        VALUES ($1, $2, $3, $4, $5)
      `, [id, emailDigest, sourceDigest, intent, codeDigest(id, code)]);
      return 0;
    });
    if (retrySeconds) return { result: "rate_limited", retrySeconds } as const;

    try {
      // Keep external delivery outside the transaction. A pending or failed code cannot verify.
      await options.sendCode({ email, intent, code, expiresInSeconds: codeSeconds });
    } catch {
      console.error("Web email code delivery failed");
      await pool.query("UPDATE orth_app.email_code SET delivery = 'failed' WHERE id = $1", [id]);
      return { result: "mail_unavailable" } as const;
    }
    await pool.query(`
      UPDATE orth_app.email_code SET delivery = 'sent', expires_at = clock_timestamp() + make_interval(secs => $2)
      WHERE id = $1
    `, [id, codeSeconds]);
    await pool.query("DELETE FROM orth_app.email_code WHERE created_at < clock_timestamp() - interval '2 days'")
      .catch(() => console.error("Web email code cleanup failed"));
    return { result: "sent" } as const;
  }

  async function verifyCode(email: string, intent: EmailAuthIntent, code: string,
    session: { token: string; previous: Buffer | null; seconds: number }) {
    return inTransaction(pool, async client => {
      await lockAccountEmail(client, email);
      const { rows: [challenge] } = await client.query<CodeRecord>(`
        SELECT id, code_digest, attempt_count, used_at, expires_at <= clock_timestamp() AS expired
        FROM orth_app.email_code WHERE email_digest = $1 AND intent = $2 AND delivery = 'sent'
        ORDER BY created_at DESC, id DESC LIMIT 1
      `, [digest("email", email), intent]);
      if (!challenge) return { result: "invalid_code" } as const;
      if (challenge.used_at) return { result: "code_used" } as const;
      if (challenge.expired) return { result: "code_expired" } as const;
      if (challenge.attempt_count >= maxAttempts) return { result: "attempt_limit" } as const;
      if (!timingSafeEqual(challenge.code_digest, codeDigest(challenge.id, code))) {
        await client.query("UPDATE orth_app.email_code SET attempt_count = attempt_count + 1 WHERE id = $1", [challenge.id]);
        return { result: challenge.attempt_count + 1 >= maxAttempts ? "attempt_limit" : "invalid_code" } as const;
      }

      await client.query("UPDATE orth_app.email_code SET used_at = clock_timestamp() WHERE id = $1", [challenge.id]);
      const { rows } = await client.query<WebAccount>(`
        SELECT account_id AS id, display_name
        FROM orth_app.verified_email JOIN orth_app.account USING (account_id) WHERE email = $1
      `, [email]);
      let account = rows[0];
      if (intent === "register") {
        if (account) return { result: "email_already_registered" } as const;
        const { rows: [created] } = await client.query<WebAccount>(`
          INSERT INTO orth_app.account DEFAULT VALUES RETURNING account_id AS id, display_name
        `);
        await client.query("INSERT INTO orth_app.verified_email (email, account_id) VALUES ($1, $2)", [email, created.id]);
        account = created;
      } else if (!account) {
        return { result: "email_not_registered" } as const;
      }

      await client.query("DELETE FROM orth_app.web_session WHERE token_digest = $1 OR expires_at <= statement_timestamp()",
        [session.previous]);
      await client.query(`
        INSERT INTO orth_app.web_session (account_id, token_digest, expires_at)
        VALUES ($1, $2, clock_timestamp() + make_interval(secs => $3))
      `, [account.id, accountTokenDigest(session.token), session.seconds]);
      return { result: "verified", account } as const;
    });
  }

  return { requestCode, verifyCode };
}
