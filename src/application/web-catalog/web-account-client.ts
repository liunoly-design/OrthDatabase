export const accountApi = "/api/v1/account";

export class AccountRequestError extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(code);
  }
}

export async function accountRequest<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(accountApi + path, options);
  if (!response.ok) {
    const { error } = await response.json().catch(() => ({ error: "" }));
    throw new AccountRequestError(response.status, typeof error === "string" ? error : "");
  }
  return response.status === 204 ? undefined as T : response.json();
}

export function accountJson(method: string, body: object): RequestInit {
  return { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

export const sessionExpired = (error: unknown) => error instanceof AccountRequestError && error.status === 401;

export function revalidateRestoredPage() {
  window.addEventListener("pageshow", event => {
    if (event.persisted) window.location.reload();
  });
}
