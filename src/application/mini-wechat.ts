export interface MiniWechat {
  appId: string;
  exchangeCode(code: string): Promise<string | null>;
}

const codeEndpoint = "https://api.weixin.qq.com/sns/jscode2session";

export function miniWechatFromEnv(env: NodeJS.ProcessEnv, request = fetch): MiniWechat | undefined {
  const appId = env.ORTH_MINIPROGRAM_APP_ID;
  const secret = env.ORTH_MINIPROGRAM_APP_SECRET;
  if (!appId && !secret) return;
  if (!appId || !/^wx[0-9a-f]{16}$/i.test(appId) || !secret?.trim()) {
    throw new Error("Invalid ORTH_MINIPROGRAM_APP_ID or ORTH_MINIPROGRAM_APP_SECRET");
  }
  return {
    appId,
    async exchangeCode(code) {
      const url = new URL(codeEndpoint);
      url.search = new URLSearchParams({ appid: appId, secret, js_code: code, grant_type: "authorization_code" }).toString();
      const response = await request(url, { redirect: "error", signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error("WeChat code exchange unavailable");
      const { openid, errcode } = await response.json();
      if (errcode === 40029 || errcode === 40163) return null; // Invalid or already used code.
      if ((errcode !== undefined && errcode !== 0) ||
          typeof openid !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(openid)) {
        throw new Error("WeChat code exchange unavailable");
      }
      return openid;
    }
  };
}
