const page = document.querySelector(".account-auth");
const requestForm = document.querySelector("#request-code");
const verifyForm = document.querySelector("#verify-code");
const email = document.querySelector("#email");
const code = document.querySelector("#code");
const sendButton = document.querySelector("#send-code");
const verifyButton = document.querySelector("#verify-submit");
const statusText = document.querySelector("#auth-status");
const errorText = document.querySelector("#auth-error");
const next = page.dataset.next;
if (/^#p-[1-9]\d*$/.test(location.hash) &&
    /^\/policies\/[a-f0-9-]{36}\/versions\/[a-f0-9-]{36}\/?(?:\?[^#]*)?$/i.test(next)) {
  const citation = next + location.hash;
  page.dataset.next = citation;
  for (const link of document.querySelectorAll(".account-auth-links a")) {
    const destination = new URL(link.href);
    if (destination.searchParams.get("next") === next) {
      destination.searchParams.set("next", citation);
      link.href = destination.href;
    } else if (link.getAttribute("href") === next) {
      link.href = citation;
    }
  }
}
const errors = {
  invalid_email: "请输入有效的邮箱地址。",
  invalid_code: "验证码无效，请检查后重试。",
  code_expired: "验证码已过期，请重新发送。",
  code_used: "验证码已使用，请重新发送。",
  attempt_limit: "验证码尝试次数已达上限，请重新发送。",
  email_already_registered: "此邮箱已注册，请前往登录。",
  email_not_registered: "此邮箱尚未注册，请前往注册。",
  mail_unavailable: "暂时无法发送邮件，请稍后重试。",
  email_auth_disabled: "此环境暂未启用邮箱验证码。",
  invalid_return_path: "返回页面无效，请重新打开登录或注册入口。"
};

async function submit(endpoint, fields) {
  const response = await fetch("/api/v1/account/email/" + endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: email.value, intent: page.dataset.intent, ...fields })
  });
  const data = await response.json().catch(() => ({}));
  if (response.ok) return data;
  if (data.error === "rate_limited") {
    const seconds = Number(response.headers.get("Retry-After"));
    throw new Error(seconds > 0 ? `验证码请求过于频繁，请在 ${seconds} 秒后重试。` : "验证码请求过于频繁，请稍后重试。");
  }
  throw new Error(Object.hasOwn(errors, data.error) ? errors[data.error] : "操作暂未完成，请稍后重试。");
}

function showFailure(failure) {
  errorText.textContent = failure instanceof TypeError ? "无法连接服务，请稍后重试。" : failure.message;
}

let busy = false;
function setBusy(value) {
  busy = value;
  sendButton.disabled = value;
  verifyButton.disabled = value;
  email.readOnly = value;
  code.readOnly = value;
}

email?.addEventListener("input", () => {
  verifyForm.hidden = true;
  sendButton.textContent = "发送验证码";
  statusText.textContent = "";
  errorText.textContent = "";
  code.value = "";
});
requestForm?.addEventListener("submit", async event => {
  event.preventDefault();
  if (busy) return;
  setBusy(true);
  errorText.textContent = "";
  try {
    await submit("request");
    statusText.textContent = "验证码已发送，请查收邮箱。";
    verifyForm.hidden = false;
    sendButton.textContent = "重新发送验证码";
    code.value = "";
    code.focus();
  } catch (failure) {
    showFailure(failure);
  } finally {
    setBusy(false);
  }
});
verifyForm?.addEventListener("submit", async event => {
  event.preventDefault();
  if (busy) return;
  setBusy(true);
  errorText.textContent = "";
  try {
    const session = await submit("verify", { code: code.value, next: page.dataset.next });
    code.value = "";
    window.location.replace(session.next);
  } catch (failure) {
    showFailure(failure);
    setBusy(false);
  }
});
if (requestForm) {
  window.addEventListener("pageshow", event => {
    if (event.persisted) window.location.reload();
  });
  requestForm.hidden = false;
}
