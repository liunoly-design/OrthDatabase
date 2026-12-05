/** @typedef {import("../contracts/web-account-v1").WebAccount} WebAccount */
/** @typedef {import("../contracts/web-access-v1").WebAccess} WebAccess */
/** @typedef {{enabled: boolean, account: WebAccount | null, access: WebAccess | null, guest_token?: string}} Session */
/** @typedef {"GET" | "POST" | "DELETE"} Method */

const sessionKey = "/api/v1/mini/session";
const base = () => getApp().globalData.apiBaseUrl;
const tokenKey = () => "orth-mini-session:" + base();
const guestKey = () => "orth-mini-guest:" + base();
/** @type {Promise<Session> | undefined} */
let session;
let revision = 0;

/** @param {unknown} data */
function errorCode(data) {
  return data && typeof data === "object" && "error" in data && typeof data.error === "string" ? data.error : "";
}

/** @param {string} path @param {Method} [method] @param {Record<string, string>} [body] */
function request(path, method = "GET", body) {
  const origin = base();
  if (!origin) return Promise.reject(new Error("应用服务地址未配置"));
  const token = wx.getStorageSync(tokenKey());
  const guest = wx.getStorageSync(guestKey());
  return new Promise((resolve, reject) => wx.request({
    url: origin + path,
    method,
    data: body,
    header: {
      "X-Orth-Mini-Client": "1",
      ...(token && { Authorization: "Bearer " + token }),
      ...(guest && { "X-Orth-Mini-Guest": guest })
    },
    timeout: 10000,
    success: ({ data, statusCode }) => {
      if (statusCode >= 200 && statusCode < 300) { resolve(data); return; }
      const code = errorCode(data);
      if (code === "session_expired" && wx.getStorageSync(tokenKey()) === token) {
        wx.removeStorageSync(tokenKey());
        session = undefined;
        revision++;
      }
      reject(Object.assign(new Error("应用请求失败"), { status: statusCode, code }));
    },
    fail: reject
  }));
}

/** @param {boolean} [refresh] */
function readSession(refresh = false) {
  if (refresh) session = undefined;
  session ??= request(sessionKey).then(value => {
    const result = /** @type {Session} */ (value);
    if (result.guest_token) wx.setStorageSync(guestKey(), result.guest_token);
    return result;
  }).catch(error => {
    session = undefined;
    throw error;
  });
  return session;
}

/** @template T @param {string} path @returns {Promise<T>} */
async function readData(path) {
  const before = revision;
  await readSession();
  const result = await request(path);
  if (before !== revision) throw Object.assign(new Error("会话已更换"), { code: "session_changed" });
  return /** @type {T} */ (result);
}

/** @param {string} [bindingCode] */
async function signIn(bindingCode) {
  const code = await new Promise((resolve, reject) => wx.login({
    success: result => result.code ? resolve(result.code) : reject(new Error("微信登录暂不可用")),
    fail: reject
  }));
  const { token } = /** @type {{token: string}} */ (await request(sessionKey, "POST",
    { code: String(code), ...(bindingCode && { binding_code: bindingCode }) }));
  wx.setStorageSync(tokenKey(), token);
  revision++;
  return readSession(true);
}

async function signOut() {
  await request(sessionKey, "DELETE");
  wx.removeStorageSync(tokenKey());
  revision++;
  return readSession(true);
}

/** @param {unknown} error @param {string} [fallback] */
function dataError(error, fallback = "") {
  switch (error && typeof error === "object" && "code" in error ? error.code : "") {
    case "session_expired": return "登录已失效，请重新登录。";
    case "session_changed": return "登录状态已更新，请重试。";
    case "guest_archive_limit": return "游客档案额度已用完，请登录后继续查看。";
    case "guest_pagination": return "游客可查看首屏结果，请登录后继续查询。";
    case "login_required": return "请登录后查看。";
    case "feature_forbidden": return "当前账号暂无此项权限。";
    default: return fallback;
  }
}

module.exports = { readSession, readData, signIn, signOut, dataError, sessionRevision: () => revision };
