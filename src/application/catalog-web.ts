import { randomBytes } from "node:crypto";
import express from "express";
import type { Response } from "express";
import type { Pool } from "pg";
import { pageCsp, siteHeader } from "./page.ts";
import { validCatalogKeyPart } from "./catalog-system-query.ts";
import { isWebObjectKind, parseWebFilters, searchWebCatalog, webCatalogArchive } from "./catalog-web-query.ts";
import { readPriceSnapshot } from "./procurement-query.ts";

function webShell(res: Response, archive: boolean) {
  const nonce = randomBytes(18).toString("base64");
  const title = archive ? "耗材档案" : "骨科耗材查询";
  res.set("Content-Security-Policy", pageCsp.replace("style-src 'self'", `style-src 'self' 'nonce-${nonce}'`));
  res.send(`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title} · 骨科集采</title>
  <link rel="stylesheet" href="/assets/price-query/price.css">
  <link rel="stylesheet" href="/assets/price-query/catalog-web/catalog.css">
  <script src="/assets/price-query/catalog-web/catalog.js" defer></script>
</head>
<body class="catalog-web">
  ${siteHeader}
  <main id="catalog-web" data-style-nonce="${nonce}">
    <p role="status">正在加载${title}…</p>
    <noscript>需要启用 JavaScript 才能打开查询与档案。</noscript>
  </main>
</body>
</html>`);
}

export function createWebCatalogRouter(pool: Pool) {
  const router = express.Router();
  router.get("/catalog/search", (_req, res) => { webShell(res, false); });
  router.get("/catalog/archive/:kind/:namespace/:value", (req, res) => {
    const { kind, namespace, value } = req.params;
    if (!isWebObjectKind(kind) || !validCatalogKeyPart(namespace) || !validCatalogKeyPart(value)) {
      res.status(400).type("text").send("档案标识无效。");
      return;
    }
    webShell(res, true);
  });
  router.get("/api/v1/catalog/search", async (req, res) => {
    const filters = parseWebFilters(req.query);
    if (!filters) {
      res.status(400).json({ error: "invalid_catalog_search" });
      return;
    }
    res.json(await readPriceSnapshot(pool, (db) => searchWebCatalog(db, filters)));
  });
  router.get("/api/v1/catalog/archive/:kind/:namespace/:value", async (req, res) => {
    const { kind, namespace, value } = req.params;
    const filters = parseWebFilters(req.query);
    if (!isWebObjectKind(kind) || !validCatalogKeyPart(namespace) || !validCatalogKeyPart(value) || !filters) {
      res.status(400).json({ error: "invalid_catalog_archive" });
      return;
    }
    const result = await readPriceSnapshot(pool, (db) => webCatalogArchive(db, kind, namespace, value, filters.fields));
    if (result) res.json(result);
    else res.status(404).json({ error: "catalog_archive_not_found" });
  });
  return router;
}
