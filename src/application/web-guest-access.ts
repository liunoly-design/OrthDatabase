import type { Request, Response } from "express";
import type { Pool } from "pg";
import type { WebObjectKey } from "../../contracts/catalog-web-v1.d.ts";
import { escapeHtml as h } from "../http.ts";
import { accountTokenDigest, newAccountToken, sessionTokenDigest } from "./account-key.ts";
import { accountReturnSuffix } from "./account-return-path.ts";
import { pageCsp, publicPage, siteHeaderWithAccountReturn } from "./page.ts";
import type { CurrentWebAccess } from "./web-access.ts";
import { catalogQuoteDetail } from "./catalog-web-prices.ts";
import { readPriceSnapshot } from "./procurement-query.ts";

const guestCookieAge = 365 * 24 * 60 * 60 * 1000;

export function isWebGuest(res: Response) {
  const access: CurrentWebAccess | undefined = res.locals.webAccess;
  return access?.group === null;
}

export function identifyWebGuest(req: Request, res: Response, secure: boolean) {
  const name = secure ? "__Host-orth_web_guest" : "orth_web_guest";
  const digest = sessionTokenDigest(req.get("Cookie"), name);
  if (digest) res.locals.webGuestDigest = digest;
  else if (req.method === "GET") {
    const token = newAccountToken();
    res.cookie(name, token, { path: "/", httpOnly: true, secure, sameSite: "lax", maxAge: guestCookieAge });
    res.locals.webGuestDigest = accountTokenDigest(token);
  }
}

export function guestObjectKey({ kind, key: { namespace, value } }: WebObjectKey) {
  return JSON.stringify([kind, namespace, value]);
}

export async function authorizeGuestArchive(pool: Pool, req: Request, res: Response, key: string, equivalent: string[] = []) {
  if (!isWebGuest(res)) return true;
  if (res.destroyed) return false;
  const digest: Buffer | undefined = res.locals.webGuestDigest;
  if (digest) {
    const consume = req.method === "GET" && !/prefetch|prerender/i.test(req.get("Sec-Purpose") ?? req.get("Purpose") ?? "");
    const { rows: [{ granted }] } = await pool.query<{ granted: boolean }>(
      "SELECT orth_app.grant_web_guest_archive($1, $2, $3, $4) AS granted", [digest, key, equivalent, consume]
    );
    if (granted) return true;
  }
  denyGuest(req, res, "guest_archive_limit");
  return false;
}

export async function authorizeGuestQuote(pool: Pool, req: Request, res: Response, priceId: string, objects?: WebObjectKey[]) {
  if (!isWebGuest(res)) return true;
  const linked = objects ?? (await readPriceSnapshot(pool, db => catalogQuoteDetail(db, priceId, undefined, true, true)))?.objects ?? [];
  const { object_namespace, object_value } = req.query;
  const selected = linked.filter(({ key }) => key.namespace === object_namespace && key.value === object_value);
  const object = selected.length === 1 ? selected[0] : linked.length === 1 ? linked[0] : null;
  // An unscoped price with several possible archives can use an existing linked grant.
  const quote = JSON.stringify(["price", priceId]);
  return authorizeGuestArchive(pool, req, res, object ? guestObjectKey(object) : quote, [quote, ...linked.map(guestObjectKey)]);
}

export function guestPaginationRequested(query: Request["query"], prefix = "") {
  const page = query[prefix + "page"];
  return query[prefix + "after"] !== undefined || query[prefix + "before"] !== undefined ||
    (page !== undefined && page !== "1");
}

export function denyGuest(req: Request, res: Response, error: "guest_pagination" | "guest_archive_limit") {
  res.set("Cache-Control", "private, no-store").status(401);
  if (req.originalUrl.toLowerCase().startsWith("/api/")) {
    res.json({ error });
    return;
  }
  const title = error === "guest_pagination" ? "登录后查看后续结果" : "登录后继续查看档案";
  const description = error === "guest_pagination" ? "游客可查看每次查询的首屏结果。" : "本浏览器的游客档案额度已用完。";
  const next = h(accountReturnSuffix(req.originalUrl));
  res.set("Content-Security-Policy", pageCsp).send(publicPage(title,
    `<section class="card"><h1>${title}</h1><p>${description}</p>
      <p data-guest-auth-links><a href="/register${next}">注册</a> · <a href="/login${next}">登录</a></p>
      <p><a href="/">返回耗材查询</a></p></section>`, undefined, siteHeaderWithAccountReturn(undefined, null)));
}

export function guestSearchDestination(path: string, query: Request["query"]) {
  const legacy = /^(\/api\/v1)?\/catalog\/(systems|products)$/.exec(path);
  if (!legacy) return null;
  const params = new URLSearchParams({ kind: legacy[2] === "systems" ? "system" : "products" });
  if (typeof query.q === "string") params.set("q", query.q);
  return (legacy[1] ?? "") + "/catalog/search?" + params;
}

export function guestArchiveDestination(req: Request) {
  const old = /^(\/api\/v1)?\/catalog\/(?:systems\/([^/]+)\/([^/]+)|products\/(component|product_spec)\/([^/]+)\/([^/]+))\/?$/i.exec(req.path);
  if (!old) return null;
  const [api, kind, namespace, value] = [old[1] ?? "", old[4] ?? "system", old[2] ?? old[5], old[3] ?? old[6]];
  return api.toLowerCase() + "/catalog/archive/" + kind.toLowerCase() + "/" + namespace + "/" + value + req.originalUrl.slice(req.path.length);
}
