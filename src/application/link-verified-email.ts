import { readFileSync } from "node:fs";
import { connect } from "../database.ts";
import { lockAccountEmail, normalizeAccountEmail } from "./account-email-address.ts";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

async function linkVerifiedEmail() {
  const input = JSON.parse(readFileSync(0, "utf8"));
  const email = normalizeAccountEmail(input?.email);
  const accountId = typeof input?.account_id === "string" ? input.account_id.toLowerCase() : "";
  const evidence = typeof input?.verification_reference === "string" ? input.verification_reference.trim() : "";
  if (!email || !uuid.test(accountId) || !evidence || Array.from(evidence).length > 500 || /[\p{Cc}\p{Cf}]/u.test(evidence)) {
    throw new Error("Invalid reviewed association");
  }
  const pool = connect("ORTH_ACCOUNT_MIGRATION_DATABASE_URL");
  try {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await lockAccountEmail(client, email);
      const inserted = await client.query(`
        INSERT INTO orth_app.verified_email (email, account_id, verification_source, verification_reference)
        SELECT $1, account_id, 'reviewed_migration', $3 FROM orth_app.account WHERE account_id = $2
        ON CONFLICT DO NOTHING RETURNING account_id
      `, [email, accountId, evidence]);
      if (!inserted.rowCount) {
        const existing = await client.query("SELECT 1 FROM orth_app.verified_email WHERE email = $1 AND account_id = $2",
          [email, accountId]);
        if (!existing.rowCount) throw new Error("The account is missing or the verified email association conflicts");
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

try {
  await linkVerifiedEmail();
  process.stdout.write("Verified email association recorded.\n");
} catch {
  process.stderr.write("Could not record verified email association. Check the reviewed JSON, account ID, association conflicts, and migration database permissions.\n");
  process.exitCode = 1;
}
