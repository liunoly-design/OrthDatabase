import { connect } from "../database.ts";
import { accountTokenDigest, displayName, issueWebKey } from "./account-key.ts";

const name = displayName(process.argv[2]);
if (!name || process.argv.length !== 3) {
  process.stderr.write("Usage: node src/application/issue-web-key.ts DISPLAY_NAME\n");
  process.exitCode = 1;
} else {
  try {
    const pool = connect("ORTH_APPLICATION_DATABASE_URL");
    try {
      const key = issueWebKey();
      await pool.query(`
        WITH issued AS (INSERT INTO orth_app.account(display_name) VALUES ($1) RETURNING account_id)
        INSERT INTO orth_app.web_key(account_id,key_digest) SELECT account_id,$2 FROM issued
      `, [name, accountTokenDigest(key)]);
      process.stdout.write(key + "\n");
    } finally {
      await pool.end();
    }
  } catch {
    process.stderr.write("Could not issue the Web account key. Check application database configuration and migrations.\n");
    process.exitCode = 1;
  }
}
