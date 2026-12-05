import { createUdiSourceQueryRouter } from "./udi-source-query.ts";
import { createProvincialPrices } from "./provincial-prices.ts";
import { createPolicyAnalysisRouter } from "./policy-analysis.ts";
import type { PolicyAgentConfig } from "./policy-agent.ts";
import { createPolicyLibraryRouter } from "./policy-library.ts";
import { createSpecificationQueryRouter } from "./specification-query.ts";
import { fileURLToPath } from "node:url";
import express from "express";
import { createHttpApp, handleHttpError } from "../http.ts";
import type { Pool } from "pg";
import { createCatalogSystemPageRouter } from "./catalog-system-page.ts";
import { createCatalogSystemQueryRouter } from "./catalog-system-query.ts";
import { createCatalogProductRouter } from "./catalog-product-query.ts";
import { createWebCatalogRouter, webShell } from "./catalog-web.ts";
import { beijingQueryDay } from "./catalog-applicability.ts";
import { createFeedbackIntake, parseFeedbackContext } from "./feedback.ts";
import { pageCsp, publicPage, webPageForRequest } from "./page.ts";
import { pricePage } from "./price-page.ts";
import { createPriceQueryRouter } from "./price-query.ts";
import { queryProcurementReductions } from "./procurement-reduction.ts";
import { procurementPage } from "./procurement-page.ts";
import { queryProcurementExecution, resolveProcurementRound } from "./procurement-execution.ts";
import { createProcurementQueryRouter, procurementFilters, queryProcurement, readPriceSnapshot } from "./procurement-query.ts";
import { canReadPriceHistory } from "./web-access.ts";
import { createWebAccountRouter, type WebAccountOptions } from "./web-account.ts";
import { authorizeGuestQuote, isWebGuest } from "./web-guest-access.ts";

const assets = fileURLToPath(new URL("./public", import.meta.url));

interface ApplicationOptions extends WebAccountOptions {
  feedbackTrustProxy?: string;
  catalogNow?: () => Date;
  policyNow?: () => Date;
  policyAgent?: PolicyAgentConfig;
}

export function createApplicationApp(pool: Pool, options: ApplicationOptions = {}) {
  const app = createHttpApp();

  if (options.feedbackTrustProxy) app.set("trust proxy", options.feedbackTrustProxy);
  app.use(createWebAccountRouter(pool, options));
  app.use("/api/v1/feedback", createFeedbackIntake(pool));
  app.get("/feedback", (req, res) => {
    const { source, price_id, ...filters } = req.query;
    const context = parseFeedbackContext(price_id === undefined ? { page: source, filters } :
      Object.keys(filters).length === 0 ? { page: source, price_id } : null);
    res.set("Referrer-Policy", "no-referrer");
    if (context) webShell(res, "提交反馈", "catalog", context);
    else res.set("Content-Security-Policy", pageCsp).status(400).send(publicPage("提交反馈",
      '<h1>提交反馈</h1><p role="alert">反馈入口无效，请从查询结果或价格详情打开。</p><p><a href="/">返回查价首页</a></p>'));
  });
  app.use(createWebCatalogRouter(pool, options.catalogNow));
  app.use(createPolicyLibraryRouter(pool, options.policyNow));
  app.use(createPolicyAnalysisRouter(pool, options.policyAgent, options.catalogNow));
  app.use("/api/v1/specifications", createSpecificationQueryRouter(pool));
  app.use("/api/v1/prices", createPriceQueryRouter(pool));
  app.use("/api/v1/catalog/udi", createUdiSourceQueryRouter(pool));
  app.use("/api/v1/procurement", createProcurementQueryRouter(pool, options.catalogNow));
  app.use("/api/v1/catalog", createCatalogSystemQueryRouter(pool));
  app.use(createProvincialPrices(pool));

  app.get("/prices", (req, res) => {
    const priceId = typeof req.query.price_id === "string" ? req.query.price_id.trim() : "";
    if (priceId) res.redirect(303, `/prices/${encodeURIComponent(priceId)}`);
    else res.set("Content-Security-Policy", pageCsp).send(webPageForRequest(res, pricePage, req.originalUrl));
  });

  app.get("/prices/:priceId", async (req, res) => {
    if (isWebGuest(res)) {
      const { priceId } = req.params;
      const { rowCount } = await pool.query("SELECT 1 FROM orth_catalog.price_v1 WHERE price_id = $1", [priceId]);
      if (!rowCount) res.status(404);
      else if (!await authorizeGuestQuote(pool, req, res, priceId)) return;
    }
    res.set("Content-Security-Policy", pageCsp).send(webPageForRequest(res, pricePage, req.originalUrl));
  });
  app.get("/procurement", async (req, res) => {
    const filters = procurementFilters(req.query);
    res.set("Content-Security-Policy", pageCsp);
    if (!filters) {
      res.status(400).send(webPageForRequest(res, procurementPage({}, null), req.originalUrl));
      return;
    }
    const round = resolveProcurementRound(filters);
    const date = filters.date ?? beijingQueryDay(options.catalogNow?.() ?? new Date());
    const { results, execution, reduction } = await readPriceSnapshot(pool, async reader => ({
      results: await queryProcurement(reader, filters),
      execution: round && await queryProcurementExecution(reader, round, date),
      reduction: round && await queryProcurementReductions(reader, res.locals.webAccess, {
        category: round.category, round_id: round.round_id, region: filters.region ?? "全国", date
      })
    }));
    res.send(webPageForRequest(res, procurementPage(filters, results, execution, canReadPriceHistory(res), reduction), req.originalUrl));
  });

  app.use("/assets/price-query/catalog-web", express.static(assets + "/catalog-web", {
    index: false, setHeaders: res => res.setHeader("Cache-Control", "public, max-age=0, must-revalidate")
  }));
  app.use("/assets/price-query", express.static(assets, { index: false }));
  app.use("/catalog", (_req, res, next) => {
    res.set("Content-Security-Policy", pageCsp);
    next();
  }, createCatalogSystemPageRouter(pool));
  app.use(createCatalogProductRouter(pool));
  app.use("/catalog", ((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    const badRequest = error.status === 400;
    if (!badRequest) console.error(error);
    res.status(badRequest ? 400 : 500).send(publicPage("查询暂未完成",
      `<h1>查询暂未完成</h1>
      <p class="state state-error" role="alert">${badRequest ? "查询条件无效，请检查输入。" : "暂时无法查询目录，请稍后重试。"}</p>
      <p><a href="/">返回查价首页</a></p>`));
  }) satisfies express.ErrorRequestHandler);

  app.use(handleHttpError);
  return app;
}
