const { readSession, signIn, signOut } = require("../../session");

Page({
  data: {
    session: /** @type {Awaited<ReturnType<typeof readSession>> | null} */ (null),
    busy: false,
    error: ""
  },

  onLoad() { this.refresh(); },

  async refresh() {
    this.setData({ busy: true, error: "" });
    try {
      this.setData({ session: await readSession(true) });
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "session_expired") {
        try {
          this.setData({ session: await readSession(), error: "登录已失效，请重新登录。" });
          return;
        } catch { /* Show the connection error below. */ }
      }
      this.setData({ error: "暂时无法读取账号，请重试。" });
    } finally {
      this.setData({ busy: false });
    }
  },

  /** @param {WechatMiniprogram.CustomEvent<{value: {binding: string}}>} event */
  async login(event) {
    if (this.data.busy) return;
    this.setData({ busy: true, error: "" });
    try {
      this.setData({ session: await signIn(event.detail.value.binding.trim()) });
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? error.code : "";
      this.setData({ error: code === "binding_required" ? "请先从网页版用户中心生成绑定码。"
        : code === "binding_unavailable" ? "绑定码已失效或账号已绑定。请核对后重试。"
        : code === "invalid_request" ? "请核对绑定码后重试。" : "微信登录暂未完成，请重试。" });
    } finally {
      this.setData({ busy: false });
    }
  },

  async logout() {
    if (this.data.busy) return;
    this.setData({ busy: true, error: "" });
    try {
      this.setData({ session: await signOut() });
    } catch {
      this.setData({ error: "退出暂未完成，请重试。" });
    } finally {
      this.setData({ busy: false });
    }
  }
});
