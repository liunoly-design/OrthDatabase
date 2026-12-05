import { escapeHtml as h } from "../http.ts";
import type { FeedbackContext } from "../feedback-contract.ts";
import { dossierId, sendDossierFile } from "../dossier-file.ts";
import { randomBytes } from "node:crypto";
import express from "express";
import type { Response } from "express";
import type { Pool } from "pg";
import type { WebCatalogArchive, WebEntityArchive, WebEntityKind, WebPriceDetail } from "../../contracts/catalog-web-v1.d.ts";
import { catalogSearchHeader, pageCsp, siteHeaderWithAccountReturn } from "./page.ts";
import { canReadPriceHistory, denyFeature, guestLimits } from "./web-access.ts";
import { authorizeGuestArchive, authorizeGuestQuote, denyGuest, guestObjectKey, guestPaginationRequested, isWebGuest } from "./web-guest-access.ts";
import { validCatalogKeyPart } from "./catalog-system-query.ts";
import { catalogSearchCategories, isWebObjectKind, parseEntityPage, parseWebFilters, searchWebCatalog, webCatalogArchive, webCatalogPriceHistory, webEntityArchive } from "./catalog-web-query.ts";
import { readPriceSnapshot } from "./procurement-query.ts";
import { catalogQuoteDetail, catalogQuoteObjectLimit } from "./catalog-web-prices.ts";
import { beijingQueryDay } from "./catalog-applicability.ts";

const entityTitles = {
  enterprise: "厂家档案", registration: "注册证档案", insurance: "医保编码详情"
} satisfies Record<WebEntityKind, string>;

function isEntityKind(kind: unknown): kind is WebEntityKind {
  return typeof kind === "string" && Object.hasOwn(entityTitles, kind);
}

function validEntityKey(kind: WebEntityKind, value: unknown): value is string {
  if (!validCatalogKeyPart(value) || /[\u0000-\u001f]/.test(value)) return false;
  return kind !== "insurance" || /^[A-Z0-9]{27}$/.test(value);
}

export function webShell(res: Response, title: string, bundle = "catalog", feedback?: FeedbackContext,
  header = siteHeaderWithAccountReturn(undefined, res.locals.webAccess?.permissions),
  archive?: WebCatalogArchive | WebEntityArchive | WebPriceDetail) {
  const nonce = randomBytes(18).toString("base64");
  res.set("Content-Security-Policy", pageCsp.replace("style-src 'self'", `style-src 'self' 'nonce-${nonce}'`));
  res.send(`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title} · 骨科集采</title>
  <link rel="icon" href="/assets/price-query/english-short-light.svg">
  <link rel="stylesheet" href="/assets/price-query/price.css">
  <link rel="stylesheet" href="/assets/price-query/catalog-web/catalog.css">
  <script src="/assets/price-query/catalog-web/${bundle}.js" defer></script>
</head>
<body class="catalog-web">
  ${header}
  <main id="catalog-web" data-style-nonce="${nonce}"${feedback ? ` data-feedback-context="${h(JSON.stringify(feedback))}"` : ""}${res.locals.webAccess ? ` data-web-access="${h(JSON.stringify(res.locals.webAccess))}"` : ""}${archive ? ` data-catalog-archive="${h(JSON.stringify(archive))}"` : ""}>
    <p role="status">正在加载${title}…</p>
    <noscript>需要启用 JavaScript 才能打开查询与档案。</noscript>
  </main>
</body>
</html>`);
}

export function createWebCatalogRouter(pool: Pool, now = () => new Date()) {
  const router = express.Router();
  router.get("/topics", (req, res) => {
    if (req.path !== "/topics") {
      res.redirect(308, "/topics");
      return;
    }
    webShell(res, "集采专题");
  });
  router.get(["/", "/catalog/search"], (req, res) => {
    if (req.path !== "/" && req.path !== "/catalog/search") {
      res.redirect(308, "/catalog/search" + req.originalUrl.slice(req.path.length));
      return;
    }
    webShell(res, "骨科耗材查询", "catalog", undefined,
      catalogSearchHeader(req.originalUrl === "/" ? undefined : req.originalUrl));
  });
  const catalogPage = (res: Response, path: string, title: string, archive?: WebCatalogArchive | WebEntityArchive | WebPriceDetail) =>
    webShell(res, title, "catalog", undefined, siteHeaderWithAccountReturn(path, res.locals.webAccess?.permissions), archive);
  router.get("/catalog/udi", (req, res) => { catalogPage(res, req.originalUrl, "国家 UDI 查询"); });
  router.get(["/catalog/quotes/:priceId", "/api/v1/catalog/quotes/:priceId"], async (req, res) => {
    const { priceId } = req.params;
    const { object_namespace, object_value } = req.query;
    const html = !req.path.toLowerCase().startsWith("/api/");
    const guest = isWebGuest(res);
    if (html && !guest) { catalogPage(res, req.originalUrl, "价格详情"); return; }
    if (!validCatalogKeyPart(priceId)) {
      res.status(400);
      if (html) res.type("text").send("价格编码无效。");
      else res.json({ error: "invalid_price_id" });
      return;
    }
    const preferred = validCatalogKeyPart(object_namespace) && validCatalogKeyPart(object_value)
      ? { namespace: object_namespace, value: object_value } : undefined;
    const result = await readPriceSnapshot(pool, db => catalogQuoteDetail(db, priceId, preferred, true, guest));
    if (!result) {
      res.status(404);
      if (html) catalogPage(res, req.originalUrl, "价格详情");
      else res.json({ error: "price_not_found" });
      return;
    }
    if (!await authorizeGuestQuote(pool, req, res, priceId, result.objects)) return;
    if (guest) result.objects = result.objects.slice(0, catalogQuoteObjectLimit);
    if (!canReadPriceHistory(res)) {
      delete result.published_versions;
      delete result.related_trauma_prices;
      result.supersedes_price_id = null;
      result.superseded_by_price_id = null;
    }
    if (html) catalogPage(res, req.originalUrl, "价格详情", result);
    else res.json(result);
  });
  router.get(["/catalog/entities/:kind/:value", "/api/v1/catalog/entities/:kind/:value"], async (req, res) => {
    const { kind, value } = req.params;
    const html = !req.path.toLowerCase().startsWith("/api/");
    const invalid = () => {
      res.status(400);
      if (html) res.type("text").send("档案标识无效。");
      else res.json({ error: "invalid_catalog_archive" });
    };
    if (!isEntityKind(kind) || !validEntityKey(kind, value)) { invalid(); return; }
    const guest = isWebGuest(res);
    if (html && !guest) { catalogPage(res, req.originalUrl, entityTitles[kind]); return; }
    if (guest && guestPaginationRequested(req.query, html ? "entity_" : "")) {
      denyGuest(req, res, "guest_pagination");
      return;
    }
    const page = parseEntityPage(html ? { after: req.query.entity_after, before: req.query.entity_before } : req.query);
    const { object_kind, object_namespace, object_value } = req.query;
    const scoped = [object_kind, object_namespace, object_value].some(part => part !== undefined);
    const target = isWebObjectKind(object_kind) && validCatalogKeyPart(object_namespace) && validCatalogKeyPart(object_value)
      ? { kind: object_kind, key: { namespace: object_namespace, value: object_value } } : undefined;
    if (!page || (scoped && (kind !== "registration" || !target))) { invalid(); return; }
    const size = guest ? (await guestLimits(pool)).page_size : undefined;
    const result = await readPriceSnapshot(pool, db => webEntityArchive(db, kind, value, page, target, size));
    if (!result) {
      res.status(404);
      if (html) catalogPage(res, req.originalUrl, entityTitles[kind]);
      else res.json({ error: "catalog_archive_not_found" });
      return;
    }
    const key = target ? guestObjectKey(target) : JSON.stringify(["entity", kind, value]);
    if (!await authorizeGuestArchive(pool, req, res, key)) return;
    if (html) catalogPage(res, req.originalUrl, entityTitles[kind], result);
    else res.json(result);
  });
  router.get("/api/v1/catalog/search/options", async (req, res) => {
    const { kind = "all" } = req.query;
    if (kind !== "all" && kind !== "system" && kind !== "products") {
      res.status(400).json({ error: "invalid_catalog_search" });
      return;
    }
    res.json({ categories: await catalogSearchCategories(pool, kind) });
  });
  router.get("/api/v1/catalog/search", async (req, res) => {
    const filters = parseWebFilters(req.query);
    if (!filters) {
      res.status(400).json({ error: "invalid_catalog_search" });
      return;
    }
    const date = (filters.current || res.locals.webAccess) ? beijingQueryDay(now()) : null;
    const size = isWebGuest(res) ? (await guestLimits(pool)).page_size : undefined;
    res.json(await readPriceSnapshot(pool, (db) => searchWebCatalog(db, filters, date, size)));
  });
  router.get("/api/v1/catalog/archive/:kind/:namespace/:value/materials/:id", async (req, res) => {
    const { id, kind, namespace, value } = req.params;
    if (!dossierId.test(id) || !isWebObjectKind(kind) || !validCatalogKeyPart(namespace) || !validCatalogKeyPart(value)) {
      res.sendStatus(404);
      return;
    }
    const { rows: [file] } = await pool.query("SELECT * FROM orth_catalog.dossier_file($1,$2,$3,$4)", [id, kind, namespace, value]);
    if (!file) { res.sendStatus(404); return; }
    if (await authorizeGuestArchive(pool, req, res, guestObjectKey({ kind, key: { namespace, value } }))) sendDossierFile(res, file);
  });
  router.get("/api/v1/catalog/archive/:kind/:namespace/:value/price-history", async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    if (!res.locals.webAccess?.group || !canReadPriceHistory(res)) {
      denyFeature(res, req.originalUrl, !!res.locals.webAccess?.group);
      return;
    }
    const { kind, namespace, value } = req.params;
    if (!isWebObjectKind(kind) || !validCatalogKeyPart(namespace) || !validCatalogKeyPart(value)) {
      res.status(400).json({ error: "invalid_catalog_archive" });
      return;
    }
    const date = beijingQueryDay(now());
    const result = await readPriceSnapshot(pool, db => webCatalogPriceHistory(db, kind, namespace, value, date));
    if (result) res.json(result);
    else res.status(404).json({ error: "catalog_archive_not_found" });
  });
  router.get(["/catalog/archive/:kind/:namespace/:value", "/api/v1/catalog/archive/:kind/:namespace/:value"], async (req, res) => {
    const { kind, namespace, value } = req.params;
    const html = !req.path.toLowerCase().startsWith("/api/");
    if (!isWebObjectKind(kind) || !validCatalogKeyPart(namespace) || !validCatalogKeyPart(value) || (!html && !parseWebFilters(req.query))) {
      res.status(400);
      if (html) res.type("text").send("档案标识无效。");
      else res.json({ error: "invalid_catalog_archive" });
      return;
    }
    if (html && !isWebGuest(res)) { catalogPage(res, req.originalUrl, "耗材档案"); return; }
    const currentDate = res.locals.webAccess ? beijingQueryDay(now()) : undefined;
    const result = await readPriceSnapshot(pool, db => webCatalogArchive(db, kind, namespace, value, currentDate));
    if (!result) {
      res.status(404);
      if (html) catalogPage(res, req.originalUrl, "耗材档案");
      else res.json({ error: "catalog_archive_not_found" });
      return;
    }
    const equivalent: string[] = [];
    const device = kind === "udi" && result.object.kind === "udi" && result.authority_records.nmpa[0];
    if (device && isWebGuest(res)) {
      const { rows: [{ alias }] } = await pool.query<{ alias: string }>(
        "SELECT orth_catalog.udi_issuer_di_id($1,$2) AS alias", [device.issuer, device.di]);
      for (const id of new Set([value, alias])) {
        equivalent.push(guestObjectKey({ kind, key: { namespace, value: id } }));
      }
    }
    if (!await authorizeGuestArchive(pool, req, res, guestObjectKey(result.object), equivalent)) return;
    if (html) catalogPage(res, req.originalUrl, "耗材档案", result);
    else res.json(result);
  });
  return router;
}
