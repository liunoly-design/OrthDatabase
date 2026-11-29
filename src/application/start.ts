import { connect } from "../database.ts";
import { serve } from "../serve.ts";
import { createApplicationApp } from "./app.ts";
import { webEmailAuthFromEnv } from "./web-email-delivery.ts";

const pool = connect("ORTH_APPLICATION_DATABASE_URL");
pool.on("error", (error) => console.error("Application PostgreSQL connection lost", error));

let app: ReturnType<typeof createApplicationApp>;
try {
  app = createApplicationApp(pool, {
    feedbackTrustProxy: process.env.ORTH_FEEDBACK_TRUST_PROXY,
    origin: process.env.ORTH_WEB_ACCOUNT_ORIGIN,
    emailAuth: webEmailAuthFromEnv(process.env),
    sessionSeconds: process.env.ORTH_WEB_SESSION_SECONDS === undefined ? undefined : Number(process.env.ORTH_WEB_SESSION_SECONDS)
  });
  await pool.query("SELECT 1");
} catch (error) {
  await pool.end();
  throw error;
}
await serve(app, 3000, () => pool.end());
