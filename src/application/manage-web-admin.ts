import { connect } from "../database.ts";
import { dossierId } from "../dossier-file.ts";

const [action, account, ...extra] = process.argv.slice(2);
if ((action !== "grant" && action !== "revoke") || !account || !dossierId.test(account) || extra.length) {
  process.stderr.write("Usage: node src/application/manage-web-admin.ts grant|revoke ACCOUNT_ID\n");
  process.exitCode = 1;
} else {
  try {
    const pool = connect("ORTH_ACCOUNT_MIGRATION_DATABASE_URL");
    try {
      const mutation = action === "grant"
        ? "INSERT INTO orth_app.web_access_administrator(account_id) SELECT account_id FROM target ON CONFLICT DO NOTHING"
        : "DELETE FROM orth_app.web_access_administrator WHERE account_id IN (SELECT account_id FROM target)";
      const { rows: [{ found }] } = await pool.query<{ found: boolean }>(`
        WITH target AS (SELECT account_id FROM orth_app.account WHERE account_id = $1), changed AS (${mutation})
        SELECT EXISTS(SELECT 1 FROM target) AS found
      `, [account]);
      if (!found) {
        process.stderr.write("Application account not found.\n");
        process.exitCode = 1;
      } else process.stdout.write(action === "grant" ? "Application administrator enabled.\n" : "Application administrator removed.\n");
    } finally {
      await pool.end();
    }
  } catch {
    process.stderr.write("Could not change the application administrator. Check account migration credentials and database migrations.\n");
    process.exitCode = 1;
  }
}
