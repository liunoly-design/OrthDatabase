import { connect } from "../database.ts";
import { serve } from "../serve.ts";
import { createApplicationApp } from "./app.ts";
import { webEmailAuthFromEnv } from "./web-email-delivery.ts";
import { miniWechatFromEnv } from "./mini-wechat.ts";
import { policyAgentFromEnv, type PolicyAgentConfig } from "./policy-agent.ts";

const pool = connect("ORTH_APPLICATION_DATABASE_URL");
pool.on("error", (error) => console.error("Application PostgreSQL connection lost", error));

let policyAgent: PolicyAgentConfig | undefined;
try {
  policyAgent = policyAgentFromEnv(process.env);
} catch {
  console.error("Policy Agent configuration is invalid. Check ORTH_POLICY_AGENT_URL, ORTH_POLICY_AGENT_TOKEN and ORTH_POLICY_AGENT_TIMEOUT_MS.");
}

let app: ReturnType<typeof createApplicationApp>;
try {
  app = createApplicationApp(pool, {
    feedbackTrustProxy: process.env.ORTH_FEEDBACK_TRUST_PROXY,
    origin: process.env.ORTH_WEB_ACCOUNT_ORIGIN,
    emailAuth: webEmailAuthFromEnv(process.env),
    miniWechat: miniWechatFromEnv(process.env),
    policyAgent,
    sessionSeconds: process.env.ORTH_WEB_SESSION_SECONDS === undefined ? undefined : Number(process.env.ORTH_WEB_SESSION_SECONDS)
  });
  await pool.query("SELECT 1");
} catch (error) {
  await pool.end();
  throw error;
}
await serve(app, 3000, () => pool.end());
