import { normalizeAccountEmail } from "./account-email-address.ts";
import type { WebEmailAuthOptions } from "./web-email-auth.ts";

function numberSetting(value: string | undefined) {
  return value === undefined ? undefined : Number(value);
}

export function webEmailAuthFromEnv(env: NodeJS.ProcessEnv): WebEmailAuthOptions | undefined {
  const { ORTH_WEB_EMAIL_DELIVERY_URL, ORTH_WEB_EMAIL_DELIVERY_TOKEN, ORTH_WEB_EMAIL_FROM,
    ORTH_WEB_EMAIL_CODE_SECRET } = env;
  if ([ORTH_WEB_EMAIL_DELIVERY_URL, ORTH_WEB_EMAIL_DELIVERY_TOKEN, ORTH_WEB_EMAIL_FROM,
    ORTH_WEB_EMAIL_CODE_SECRET].every(value => value === undefined)) return undefined;
  const endpoint = URL.parse(ORTH_WEB_EMAIL_DELIVERY_URL ?? "");
  const from = normalizeAccountEmail(ORTH_WEB_EMAIL_FROM);
  if (endpoint?.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
      !ORTH_WEB_EMAIL_DELIVERY_TOKEN?.trim() || !from || !ORTH_WEB_EMAIL_CODE_SECRET) {
    throw new Error("Set a credential-free HTTPS ORTH_WEB_EMAIL_DELIVERY_URL, ORTH_WEB_EMAIL_DELIVERY_TOKEN, ORTH_WEB_EMAIL_FROM and ORTH_WEB_EMAIL_CODE_SECRET");
  }
  const token = ORTH_WEB_EMAIL_DELIVERY_TOKEN;
  return {
    codeSecret: ORTH_WEB_EMAIL_CODE_SECRET,
    codeSeconds: numberSetting(env.ORTH_WEB_EMAIL_CODE_SECONDS),
    resendSeconds: numberSetting(env.ORTH_WEB_EMAIL_RESEND_SECONDS),
    windowSeconds: numberSetting(env.ORTH_WEB_EMAIL_WINDOW_SECONDS),
    maxEmailRequests: numberSetting(env.ORTH_WEB_EMAIL_MAX_EMAIL_REQUESTS),
    maxSourceRequests: numberSetting(env.ORTH_WEB_EMAIL_MAX_SOURCE_REQUESTS),
    maxAttempts: numberSetting(env.ORTH_WEB_EMAIL_MAX_ATTEMPTS),
    async sendCode({ email, intent, code, expiresInSeconds }) {
      const purpose = intent === "register" ? "注册" : "登录";
      const response = await fetch(endpoint, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(10000),
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({
          from, to: [email], subject: "骨科集采" + purpose + "验证码",
          text: `你的骨科集采${purpose}验证码为 ${code}，发送后 ${expiresInSeconds} 秒内有效。`
        })
      });
      await response.body?.cancel();
      if (!response.ok) throw new Error("Mail service rejected the delivery");
    }
  };
}
