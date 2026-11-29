import { escapeHtml as h } from "../http.ts";
import type { FeedbackContext } from "../feedback-contract.ts";
import { dossierId, sendDossierFile } from "../dossier-file.ts";
import { randomBytes } from "node:crypto";
import express from "express";
import type { Response } from "express";
import type { Pool } from "pg";
import type { WebEntityKind } from "../../contracts/catalog-web-v1.d.ts";
import { catalogSearchHeader, pageCsp, siteHeader, siteHeaderWithAccountReturn } from "./page.ts";
import { validCatalogKeyPart } from "./catalog-system-query.ts";
import { isWebObjectKind, parseEntityPage, parseWebFilters, searchWebCatalog, webCatalogArchive, webEntityArchive } from "./catalog-web-query.ts";
import { readPriceSnapshot } from "./procurement-query.ts";
import { catalogQuoteDetail } from "./catalog-web-prices.ts";
import { beijingQueryDay } from "./catalog-applicability.ts";

const entityTitles = {
  enterprise: "厂家档案", registration: "注册证档案", insurance: "医保编码详情"
} satisfies Record<WebEntityKind, string>;

function isEntityKind(kind: string): kind is WebEntityKind {
  return Object.hasOwn(entityTitles, kind);
}

function validEntityKey(kind: WebEntityKind, value: string) {
  if (!validCatalogKeyPart(value) || /[\u0000-\u001f]/.test(value)) return false;
  return kind !== "insurance" || /^[A-Z0-9]{27}$/.test(value);
}

export function webShell(res: Response, title: string, bundle = "catalog", feedback?: FeedbackContext, header = siteHeader) {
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
  <main id="catalog-web" data-style-nonce="${nonce}"${feedback ? ` data-feedback-context="${h(JSON.stringify(feedback))}"` : ""}>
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
  router.get("/catalog/quotes/:priceId", (req, res) => {
    webShell(res, "价格详情", "catalog", undefined, siteHeaderWithAccountReturn(req.originalUrl));
  });
  router.get("/api/v1/catalog/quotes/:priceId", async (req, res) => {
    const { priceId } = req.params;
    const { object_namespace, object_value } = req.query;
    if (!validCatalogKeyPart(priceId)) {
      res.status(400).json({ error: "invalid_price_id" });
      return;
    }
    const preferred = validCatalogKeyPart(object_namespace) && validCatalogKeyPart(object_value)
      ? { namespace: object_namespace, value: object_value } : undefined;
    const result = await readPriceSnapshot(pool, db => catalogQuoteDetail(db, priceId, preferred));
    if (result) res.json(result);
    else res.status(404).json({ error: "price_not_found" });
  });
  router.get("/catalog/archive/:kind/:namespace/:value", (req, res) => {
    const { kind, namespace, value } = req.params;
    if (!isWebObjectKind(kind) || !validCatalogKeyPart(namespace) || !validCatalogKeyPart(value)) {
      res.status(400).type("text").send("档案标识无效。");
      return;
    }
    webShell(res, "耗材档案", "catalog", undefined, siteHeaderWithAccountReturn(req.originalUrl));
  });
  router.get("/catalog/entities/:kind/:value", (req, res) => {
    const { kind, value } = req.params;
    if (!isEntityKind(kind) || !validEntityKey(kind, value)) {
      res.status(400).type("text").send("档案标识无效。");
      return;
    }
    webShell(res, entityTitles[kind], "catalog", undefined, siteHeaderWithAccountReturn(req.originalUrl));
  });
  router.get("/api/v1/catalog/entities/:kind/:value", async (req, res) => {
    const { kind, value } = req.params;
    const page = parseEntityPage(req.query);
    if (!isEntityKind(kind) || !validEntityKey(kind, value) || !page) {
      res.status(400).json({ error: "invalid_catalog_archive" });
      return;
    }
    const { object_kind, object_namespace, object_value } = req.query;
    const scoped = [object_kind, object_namespace, object_value].some(part => part !== undefined);
    const target = isWebObjectKind(object_kind) && validCatalogKeyPart(object_namespace) && validCatalogKeyPart(object_value)
      ? { kind: object_kind, key: { namespace: object_namespace, value: object_value } } : undefined;
    if (scoped && (kind !== "registration" || !target)) {
      res.status(400).json({ error: "invalid_catalog_archive" });
      return;
    }
    const result = await readPriceSnapshot(pool, db => webEntityArchive(db, kind, value, page, target));
    if (result) res.json(result);
    else res.status(404).json({ error: "catalog_archive_not_found" });
  });
  router.get("/api/v1/catalog/search", async (req, res) => {
    const filters = parseWebFilters(req.query);
    if (!filters) {
      res.status(400).json({ error: "invalid_catalog_search" });
      return;
    }
    const date = filters.current ? beijingQueryDay(now()) : null;
    res.json(await readPriceSnapshot(pool, (db) => searchWebCatalog(db, filters, date)));
  });
  router.get("/api/v1/catalog/archive/:kind/:namespace/:value/materials/:id", async (req, res) => {
    const { id, kind, namespace, value } = req.params;
    if (!dossierId.test(id) || !isWebObjectKind(kind) || !validCatalogKeyPart(namespace) || !validCatalogKeyPart(value)) {
      res.sendStatus(404);
      return;
    }
    const { rows: [file] } = await pool.query("SELECT * FROM orth_catalog.dossier_file($1,$2,$3,$4)", [id, kind, namespace, value]);
    if (file) sendDossierFile(res, file);
    else res.sendStatus(404);
  });
  router.get("/api/v1/catalog/archive/:kind/:namespace/:value", async (req, res) => {
    const { kind, namespace, value } = req.params;
    const filters = parseWebFilters(req.query);
    if (!isWebObjectKind(kind) || !validCatalogKeyPart(namespace) || !validCatalogKeyPart(value) || !filters) {
      res.status(400).json({ error: "invalid_catalog_archive" });
      return;
    }
    const result = await readPriceSnapshot(pool, (db) => webCatalogArchive(db, kind, namespace, value));
    if (result) res.json(result);
    else res.status(404).json({ error: "catalog_archive_not_found" });
  });
  return router;
}
