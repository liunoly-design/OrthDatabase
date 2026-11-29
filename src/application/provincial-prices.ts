import express from "express";
import type { Request, Response } from "express";
import type { Pool } from "pg";
import { escapeHtml as h } from "../http.ts";
import { positionLabel, provincialEffects, provincialPriceTypes, provincialServiceFees } from "../provincial-price-scope.ts";
import { pageCsp, publicPage, webPageForRequest } from "./page.ts";
import { authorizeGuestArchive, guestPaginationRequested, denyGuest, isWebGuest } from "./web-guest-access.ts";
import { canReadPriceHistory, guestLimits } from "./web-access.ts";

const pagePath = "/catalog/provincial-prices";
const apiPath = "/api/v1/catalog/provincial-prices";
const priceId = /^pp_[a-f0-9]{64}$/;

type PriceType = keyof typeof provincialPriceTypes;
type SearchItem = {
  price_id: string; label: string; subject_key: string; region: string; price_type: PriceType; amount: string;
  currency: string; unit: string | null; effect: keyof typeof provincialEffects; source_version: string;
};
type Price = SearchItem & {
  amount_field: string; amount_raw: string; service_fee: keyof typeof provincialServiceFees; series: string;
  effective_from: string | null; effective_through: string | null; observed_on: string | null;
};
type Evidence = {
  publisher: string; notice_url: string | null; source_url: string; source_sha256: string;
  position: Record<string, string | number>; amount_field: string; amount_raw: string; basis: string | null;
};
type Comparison = { earlier_amount: string; later_amount: string; reduction_pct: string; price_type: PriceType };

function filters(query: Request["query"]) {
  const { q = "", region = "", price_type: type = "", after = "" } = query;
  const values = [q, region, type, after];
  if (!values.every((v): v is string => typeof v === "string" && v.length <= 200 && !v.includes("\0"))) return null;
  const [name, province, kind, cursor] = values;
  if ((kind && !Object.hasOwn(provincialPriceTypes, kind)) || (cursor && !priceId.test(cursor))) return null;
  return { q: name.trim(), region: province.trim(), price_type: kind, after: cursor };
}

function web(res: Response, req: Request, title: string, contents: string) {
  res.set("Content-Security-Policy", pageCsp).send(webPageForRequest(res, publicPage(title, contents), req.originalUrl));
}

function shownAmount({ amount, currency, unit }: SearchItem) {
  return h(amount) + (currency === "CNY" ? " 元" : " " + h(currency)) + (unit ? "/" + h(unit) : "");
}

function priceList(search: NonNullable<ReturnType<typeof filters>>, items: SearchItem[], next: string | null) {
  return `<h1>省级耗材价格</h1><section class="card"><form method="get" action="${pagePath}" role="search">
    <label for="provincial-q">品名、来源标识或价格编码</label><input id="provincial-q" name="q" value="${h(search.q)}" maxlength="200">
    <label for="provincial-region">地区</label><input id="provincial-region" name="region" value="${h(search.region)}" maxlength="40">
    <label for="provincial-type">价格口径</label><select id="provincial-type" name="price_type"><option value="">全部</option>
    ${Object.entries(provincialPriceTypes).map(([key, label]) =>
      `<option value="${key}"${key === search.price_type ? " selected" : ""}>${h(label)}</option>`).join("")}</select>
    <button type="submit">查询</button></form></section>
    ${items.length ? items.map(item => `<article class="card"><h2><a href="${pagePath}/${item.price_id}">${h(item.label)}</a></h2>
      <p>${h(item.region)} · ${h(provincialPriceTypes[item.price_type])} · ${h(provincialEffects[item.effect])} · ${shownAmount(item)}</p>
      <small>${h(item.source_version)} · ${h(item.subject_key)}</small></article>`).join("") : "<p>没有匹配的已发布省级价格。</p>"}
    ${next ? `<p><a href="${pagePath}?${h(new URLSearchParams({ ...search, after: next }).toString())}">下一页</a></p>` : ""}`;
}

function priceDetail(item: Price, evidence: Evidence[], showCompare: boolean) {
  const facts = [
    ["价格编码", item.price_id], ["地区", item.region], ["价格口径", provincialPriceTypes[item.price_type]],
    ["来源效力", provincialEffects[item.effect]], ["价格", shownAmount(item)],
    ["计价单位", item.unit ?? "原件未明示"], ["服务费", provincialServiceFees[item.service_fee]],
    ["来源对象", item.subject_key], ["来源版本", item.source_version], ["适用范围", item.series],
    ["执行起日", item.effective_from], ["执行末日", item.effective_through], ["观察日", item.observed_on]
  ];
  return `<p><a href="${pagePath}">返回省级价格查询</a></p><h1>${h(item.label)}</h1>
    <section class="card"><dl>${facts.map(([label, value]) =>
      `<dt>${label}</dt><dd>${label === "价格" ? value : h(value ?? "—")}</dd>`).join("")}</dl></section>
    <h2>原件与执行依据</h2>${evidence.map(source => `<section class="card">
      <p>${h(source.publisher)} · ${h(positionLabel(source.position) ?? "—")}</p>
      <p>${h(source.amount_field)} · ${h(source.amount_raw)}</p><p><code>${h(source.source_sha256)}</code></p>
      ${source.basis ? `<p>${h(source.basis)}</p>` : ""}
      <a href="${h(source.source_url)}">官方原件</a>
      ${source.notice_url ? ` · <a href="${h(source.notice_url)}">发布公告</a>` : ""}</section>`).join("")}
    ${showCompare ? `<p><a href="${pagePath}/compare?earlier=${item.price_id}">比较同口径价格</a></p>` : ""}`;
}

async function compare(pool: Pool, earlier: string, later: string) {
  const { rows: [result] } = await pool.query<Comparison>(`
    SELECT a.amount AS earlier_amount, b.amount AS later_amount, a.price_type,
      round(100 * (a.amount - b.amount) / a.amount, 4) AS reduction_pct
    FROM orth_catalog.provincial_price_v1 a CROSS JOIN orth_catalog.provincial_price_v1 b
    WHERE a.price_id = $1 AND b.price_id = $2 AND a.price_id <> b.price_id
      AND a.price_type = b.price_type AND a.price_type IN ('award', 'listing')
      AND (a.subject_key, a.region, a.series, a.currency, a.unit, a.service_fee) =
          (b.subject_key, b.region, b.series, b.currency, b.unit, b.service_fee)
      AND a.unit IS NOT NULL AND a.service_fee IN ('included', 'excluded')
      AND a.effect = 'effective' AND b.effect = 'effective' AND a.source_version <> b.source_version
      AND a.effective_from < b.effective_from AND a.effective_through < b.effective_from
      AND EXISTS (
        SELECT FROM orth_catalog.provincial_price_evidence_v1 ea
        JOIN orth_catalog.provincial_price_evidence_v1 eb ON ea.publisher = eb.publisher
        WHERE ea.price_id = a.price_id AND eb.price_id = b.price_id
          AND ea.source_sha256 <> eb.source_sha256 AND ea.notice_url <> eb.notice_url
          AND ea.basis IS NOT NULL AND eb.basis IS NOT NULL
      )
  `, [earlier, later]);
  return result ?? null;
}

export function createProvincialPrices(pool: Pool) {
  const router = express.Router();
  const isApi = (req: Request) => req.path.toLowerCase().startsWith("/api/");
  router.get([pagePath, apiPath], async (req, res) => {
    const search = filters(req.query);
    if (!search) {
      res.status(400);
      if (isApi(req)) res.json({ error: "invalid_provincial_filter" });
      else web(res, req, "省级耗材价格", "<h1>查询条件无效</h1>");
      return;
    }
    const guest = isWebGuest(res);
    if (guest && guestPaginationRequested(req.query)) { denyGuest(req, res, "guest_pagination"); return; }
    const limit = guest ? (await guestLimits(pool)).page_size : 30;
    const { rows } = await pool.query<SearchItem>(`
      SELECT price_id, label, subject_key, region, price_type, amount, currency, unit, effect, source_version
      FROM orth_catalog.provincial_price_v1
      WHERE ($1 = '' OR lower(subject_key) = lower($1) OR price_id = $1 OR strpos(lower(label), lower($1)) > 0)
        AND ($2 = '' OR region = $2) AND ($3 = '' OR price_type = $3) AND price_id > $4
      ORDER BY price_id LIMIT $5
    `, [search.q, search.region, search.price_type, search.after, limit + 1]);
    const items = rows.slice(0, limit);
    const next = !guest && rows.length > limit ? items.at(-1)!.price_id : null;
    if (isApi(req)) res.json({ items, next_after: next });
    else web(res, req, "省级耗材价格", priceList(search, items, next));
  });
  router.get([pagePath + "/compare", apiPath + "/compare"], async (req, res) => {
    const { earlier = "", later = "" } = req.query;
    const api = isApi(req);
    if (typeof earlier !== "string" || typeof later !== "string" ||
      ((api || earlier) && !priceId.test(earlier)) || ((api || later) && !priceId.test(later))) {
      res.status(400);
      if (api) res.json({ error: "invalid_provincial_comparison" });
      else web(res, req, "比较省级价格", "<h1>价格编码无效</h1>");
      return;
    }
    const result = earlier && later ? await compare(pool, earlier, later) : null;
    if (earlier && later && !result) res.status(422);
    if (api) {
      if (result) res.json(result);
      else res.json({ error: "incompatible_provincial_prices" });
      return;
    }
    web(res, req, "比较省级价格", `<p><a href="${pagePath}">返回省级价格查询</a></p><h1>比较省级价格</h1>
      <section class="card"><form method="get" action="${pagePath}/compare">
      <label for="earlier">较早价格编码</label><input id="earlier" name="earlier" autofocus required maxlength="67" value="${h(earlier)}">
      <label for="later">较晚价格编码</label><input id="later" name="later" required maxlength="67" value="${h(later)}">
      <button type="submit">比较</button></form></section>
      ${result ? `<p>${h(provincialPriceTypes[result.price_type])} · 较早 ${h(result.earlier_amount)} 元
        · 较晚 ${h(result.later_amount)} 元 · 降幅 ${h(result.reduction_pct)}%</p>`
        : earlier && later ? "<p>这组价格不具备可比较的同口径证据。</p>" : ""}`);
  });
  router.get([pagePath + "/:price", apiPath + "/:price"], async (req, res) => {
    const api = isApi(req);
    const { price } = req.params;
    const { rows: [item] } = typeof price === "string" && priceId.test(price) ? await pool.query<Price>(
      "SELECT * FROM orth_catalog.provincial_price_v1 WHERE price_id = $1", [price]
    ) : { rows: [] };
    if (!item) {
      res.status(404);
      if (api) res.json({ error: "provincial_price_not_found" });
      else web(res, req, "省级耗材价格", "<h1>未找到已发布价格</h1>");
      return;
    }
    if (!await authorizeGuestArchive(pool, req, res, JSON.stringify(["price", price]))) return;
    const { rows: evidence } = await pool.query<Evidence>(`
      SELECT * FROM orth_catalog.provincial_price_evidence_v1 WHERE price_id = $1
      ORDER BY reviewed_at, source_sha256, position
    `, [price]);
    if (api) res.json({ ...item, evidence });
    else web(res, req, "省级耗材价格", priceDetail(item, evidence, canReadPriceHistory(res) &&
      (item.price_type === "award" || item.price_type === "listing") && item.effect === "effective" &&
      item.unit !== null && item.service_fee !== "unknown"));
  });
  return router;
}
