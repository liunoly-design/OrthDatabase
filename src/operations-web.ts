import { provincialBatchId, provincialOrdinal, reviewFilters } from "./provincial-price-operations.ts";
import { provincialReviewDetail, provincialReviewPage } from "./operations/provincial-price-page.ts";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import express from "express";
import type { ErrorRequestHandler, Request, Response } from "express";
import { monitorActions, monitorPage, monitorRunPage, monitorVersionPage } from "./operations/monitor-page.ts";
import { surveyNoticeActions, surveyTaskPage, surveyTasksPage } from "./operations/survey-page.ts";
import { publishedPriceId, type ReviewCandidate } from "./price-store.ts";
import { candidatePage, priceOriginPage, queuePage, sourcesPage, tasksPage, workbenchScript } from "./workbench.ts";

const operationsCsp = "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

export function createOperationsWeb(api: URL, applicationOrigin?: URL) {
  const app = express();
  const router = express.Router();

  app.disable("x-powered-by");
  app.use((req, res, next) => {
    const brandedPage = ["/ops/monitor", "/ops/survey", "/ops/candidates/", "/ops/prices/"]
      .some(route => req.path.startsWith(route));
    res.set({
      "Cache-Control": "no-store",
      "Content-Security-Policy": operationsCsp + (brandedPage ? "; img-src 'self'" : ""),
      "X-Content-Type-Options": "nosniff"
    });
    next();
  });
  app.get("/", (_req, res) => { res.redirect("/ops"); });
  router.get("/workbench.js", (_req, res) => {
    res.type("js").send(workbenchScript);
  });

  async function requestApi(req: Request, res: Response, path: string,
                            options: { body?: string; includeClientErrors?: boolean } = {}) {
    const headers = new Headers();
    const authorization = req.get("authorization");
    if (authorization) headers.set("authorization", authorization);
    if (req.method === "POST") {
      if (!req.is("application/json")) {
        res.sendStatus(415);
        return;
      }
      headers.set("content-type", "application/json");
    }

    const response = await fetch(new URL(path, api), {
      headers,
      method: req.method === "HEAD" ? "GET" : req.method,
      body: req.method === "POST" ? options.body ?? "{}" : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(15_000)
    });
    if (!response.ok && !(options.includeClientErrors && [400, 404, 409, 413, 415].includes(response.status))) {
      const challenge = response.headers.get("www-authenticate");
      if (challenge && response.status === 401) res.set("WWW-Authenticate", challenge);
      await response.body?.cancel();
      res.sendStatus(response.status);
      return;
    }
    return response;
  }

  async function download(req: Request, res: Response, response: globalThis.Response) {
    for (const name of ["content-type", "content-disposition"]) {
      const value = response.headers.get(name);
      if (value) res.set(name, value);
    }
    if (response.body && req.method !== "HEAD") await pipeline(response.body, res);
    else {
      await response.body?.cancel();
      res.end();
    }
  }

  router.get("/monitor/wordmark.svg", (_req, res) => {
    res.sendFile(fileURLToPath(new URL("./operations/public/english-short-light.svg", import.meta.url)));
  });
  router.get("/monitor/actions.js", (_req, res) => {
    res.type("js").send(monitorActions);
  });
  router.get("/monitor", async (req, res) => {
    const sources = await requestApi(req, res, "monitor/sources");
    if (!sources) return;
    const sourcesBody = await sources.json();
    const runs = await requestApi(req, res, "monitor/runs");
    if (runs) res.type("html").send(monitorPage(sourcesBody, await runs.json()));
  });
  for (const parameter of ["versionId", "runId"]) {
    router.param(parameter, (_req, res, next, id: string) => {
      if (/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) next();
      else res.sendStatus(404);
    });
  }
  router.get("/monitor/versions/:versionId", async (req, res) => {
    const version = await requestApi(req, res, `monitor/versions/${req.params.versionId}`);
    if (!version) return;
    const details = await version.json();
    const report = details.reconciliation_counts
      ? await requestApi(req, res, `monitor/versions/${req.params.versionId}/reconciliation`) : undefined;
    if (!details.reconciliation_counts || report) {
      res.type("html").send(monitorVersionPage(details, await report?.json()));
    }
  });
  router.get("/monitor/versions/:versionId/reconciliation", async (req, res) => {
    const response = await requestApi(req, res, `monitor/versions/${req.params.versionId}/reconciliation`);
    if (response) res.attachment("reconciliation.json").json(await response.json());
  });
  router.get("/monitor/versions/:versionId/:document", async (req, res) => {
    const { document, versionId } = req.params;
    if (document !== "attachment" && document !== "notice") {
      res.sendStatus(404);
      return;
    }
    const response = await requestApi(req, res, `monitor/versions/${versionId}/${document}`);
    if (response) await download(req, res, response);
  });
  router.get("/monitor/runs/:runId", async (req, res) => {
    const run = await requestApi(req, res, `monitor/runs/${req.params.runId}`);
    if (run) res.type("html").send(monitorRunPage(await run.json()));
  });
  router.get("/monitor/runs/:runId/notice", async (req, res) => {
    const response = await requestApi(req, res, `monitor/runs/${req.params.runId}/notice`);
    if (response) await download(req, res, response);
  });
  router.post("/monitor/sources/:sourceId/rerun", async (req, res) => {
    if (!/^[a-z0-9-]+$/.test(req.params.sourceId)) {
      res.sendStatus(404);
      return;
    }
    const response = await requestApi(req, res, `monitor/sources/${req.params.sourceId}/rerun`, { includeClientErrors: true });
    if (response) res.status(response.status).json(await response.json());
  });
  router.post("/monitor/versions/:versionId/propose", express.json({ limit: "12kb" }), async (req, res) => {
    const response = await requestApi(req, res, `monitor/versions/${req.params.versionId}/propose`,
      { body: JSON.stringify(req.body), includeClientErrors: true });
    if (response) res.status(response.status).json(await response.json());
  });

  router.get("/survey/tasks", async (req, res) => {
    const filters = new URLSearchParams();
    for (const name of ["province_code", "round_id", "status"]) {
      const value = req.query[name];
      if (value === undefined) continue;
      if (typeof value !== "string") {
        res.sendStatus(400);
        return;
      }
      filters.set(name, value);
    }
    const response = await requestApi(req, res, "survey/tasks?" + filters);
    if (response) res.type("html").send(surveyTasksPage(await response.json(), filters));
  });
  router.get("/survey/actions.js", (_req, res) => {
    res.type("js").send(surveyNoticeActions);
  });
  router.param("province", (_req, res, next, code: string) => {
    if (/^\d{2}$/.test(code)) next();
    else res.sendStatus(404);
  });
  router.param("round", (_req, res, next, round: string) => {
    if (/^[A-Za-z0-9-]{1,100}$/.test(round)) next();
    else res.sendStatus(404);
  });
  router.get("/survey/tasks/:province/:round", async (req, res) => {
    const { province, round } = req.params;
    const response = await requestApi(req, res, `survey/tasks/${province}/${round}`);
    if (response) res.type("html").send(surveyTaskPage(await response.json()));
  });
  router.post("/survey/tasks/:province/:round/notices", express.json({ limit: "48kb" }), async (req, res) => {
    const { province, round } = req.params;
    const response = await requestApi(req, res, `survey/tasks/${province}/${round}/notices`,
      { body: JSON.stringify(req.body), includeClientErrors: true });
    if (response) res.status(response.status).json(await response.json());
  });

  router.get("/nhsa", async (req, res) => {
    const response = await requestApi(req, res, "nhsa");
    if (!response) return;
    res.set("Content-Security-Policy", operationsCsp.replace(
      "style-src 'unsafe-inline'", "style-src 'self' 'unsafe-inline'; img-src 'self'"
    ));
    res.type("html").send(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <title>医保采集数据 · OrthDatabase</title><link rel="icon" href="/ops/nhsa/assets/english-short-light.svg">
      <link rel="stylesheet" href="/ops/nhsa/assets/nhsa.css"><script src="/ops/nhsa/assets/nhsa.js" defer></script>
      </head><body><div id="nhsa-root"><p role="status">正在加载医保采集数据…</p></div></body></html>`);
  });
  router.use("/nhsa/assets", express.static(fileURLToPath(new URL("./operations-public/", import.meta.url)), {
    index: false, redirect: false, fallthrough: false
  }));
  router.get("/feedback", async (req, res) => {
    if (!await requestApi(req, res, "feedback")) return;
    res.set("Content-Security-Policy", operationsCsp.replace("style-src 'unsafe-inline'",
      "style-src 'self' 'unsafe-inline'; img-src 'self'"));
    res.set("Referrer-Policy", "no-referrer");
    res.type("html").send(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <title>用户反馈 · OrthDatabase</title><link rel="icon" href="/ops/nhsa/assets/english-short-light.svg">
      <link rel="stylesheet" href="/ops/nhsa/assets/nhsa.css"><script src="/ops/nhsa/assets/feedback.js" defer></script>
      </head><body><div id="feedback-root" data-application-origin="${applicationOrigin?.origin ?? ""}">
        <p role="status">正在读取反馈列表…</p></div></body></html>`);
  });
  router.get("/replay", async (req, res) => {
    if (!await requestApi(req, res, "replay")) return;
    res.set("Content-Security-Policy", operationsCsp.replace("style-src 'unsafe-inline'",
      "style-src 'self' 'unsafe-inline'; img-src 'self'"));
    res.type("html").send(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <title>混合来源回放 · OrthDatabase</title><link rel="icon" href="/ops/nhsa/assets/english-short-light.svg">
      <link rel="stylesheet" href="/ops/nhsa/assets/nhsa.css"><script src="/ops/nhsa/assets/replay.js" defer></script>
      </head><body><div id="replay-root" data-application-origin="${applicationOrigin?.origin ?? ""}">
        <p role="status">正在读取混合来源回放…</p></div></body></html>`);
  });

  router.get("/provincial-prices", async (req, res) => {
    const filters = reviewFilters(req.query);
    if (!filters) { res.sendStatus(400); return; }
    const response = await requestApi(req, res, "provincial-prices?" + new URLSearchParams(filters));
    if (response) res.type("html").send(provincialReviewPage(await response.json(), filters));
  });
  router.get("/provincial-prices/batches/:batch/rows/:ordinal", async (req, res) => {
    const { batch, ordinal } = req.params;
    if (!provincialBatchId.test(batch) || !provincialOrdinal.test(ordinal)) { res.sendStatus(404); return; }
    const response = await requestApi(req, res, `provincial-prices/batches/${batch}/rows/${ordinal}`);
    if (response) res.type("html").send(provincialReviewDetail(await response.json(), applicationOrigin));
  });
  router.post("/provincial-prices/batches/:batch/rows/:ordinal/publish", async (req, res) => {
    const { batch, ordinal } = req.params;
    if (!provincialBatchId.test(batch) || !provincialOrdinal.test(ordinal)) { res.sendStatus(404); return; }
    const response = await requestApi(req, res, `provincial-prices/batches/${batch}/rows/${ordinal}/publish`,
      { includeClientErrors: true });
    if (response) res.status(response.status).json(await response.json());
  });

  router.get("/udi", async (req, res) => {
    if (!await requestApi(req, res, "udi")) return;
    res.set("Content-Security-Policy", operationsCsp.replace(
      "style-src 'unsafe-inline'", "style-src 'self' 'unsafe-inline'; img-src 'self'"
    ));
    res.type("html").send(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <title>药监 UDI 采集数据 · OrthDatabase</title>
      <link rel="icon" href="/ops/nhsa/assets/english-short-light.svg">
      <link rel="stylesheet" href="/ops/nhsa/assets/nhsa.css"><script src="/ops/nhsa/assets/udi.js" defer></script>
      </head><body><div id="udi-root" data-application-origin="${applicationOrigin?.origin ?? ""}"><p role="status">正在加载药监 UDI…</p></div></body></html>`);
  });

  router.get("/associations", async (req, res) => {
    if (!await requestApi(req, res, "associations")) return;
    res.set("Content-Security-Policy", operationsCsp.replace(
      "style-src 'unsafe-inline'", "style-src 'self' 'unsafe-inline'; img-src 'self'"
    ));
    res.type("html").send(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <title>编码关联审核 · OrthDatabase</title><link rel="icon" href="/ops/nhsa/assets/english-short-light.svg">
      <link rel="stylesheet" href="/ops/nhsa/assets/nhsa.css"><script src="/ops/nhsa/assets/associations.js" defer></script>
      </head><body><div id="associations-root" data-application-origin="${applicationOrigin?.origin ?? ""}">
        <p role="status">正在加载编码关联审核…</p></div></body></html>`);
  });

  router.get("/policies", async (req, res) => {
    if (!await requestApi(req, res, "policies")) return;
    res.set("Content-Security-Policy", operationsCsp.replace("style-src 'unsafe-inline'",
      "style-src 'self' 'unsafe-inline'; img-src 'self'"));
    res.type("html").send(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <title>政策采集 · OrthDatabase</title><link rel="icon" href="/ops/nhsa/assets/english-short-light.svg">
      <link rel="stylesheet" href="/ops/nhsa/assets/nhsa.css"><script src="/ops/nhsa/assets/policies.js" defer></script>
      </head><body><div id="policy-intake-root" data-application-origin="${applicationOrigin?.origin ?? ""}">
        <p role="status">正在加载政策采集…</p></div></body></html>`);
  });

  router.get("/file-index", async (req, res) => {
    if (!await requestApi(req, res, "file-index")) return;
    res.set("Content-Security-Policy", operationsCsp.replace("style-src 'unsafe-inline'",
      "style-src 'self' 'unsafe-inline'; img-src 'self'"));
    res.type("html").send(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <title>LLM 文件处理 · OrthDatabase</title><link rel="icon" href="/ops/nhsa/assets/english-short-light.svg">
      <link rel="stylesheet" href="/ops/nhsa/assets/nhsa.css"><script src="/ops/nhsa/assets/file-index.js" defer></script>
      </head><body><div id="file-index-root" data-application-origin="${applicationOrigin?.origin ?? ""}">
        <p role="status">正在加载文件索引…</p></div></body></html>`);
  });

  router.get("/materials", async (req, res) => {
    if (!await requestApi(req, res, "materials")) return;
    res.set("Content-Security-Policy", operationsCsp.replace("style-src 'unsafe-inline'",
      "style-src 'self' 'unsafe-inline'; img-src 'self'"));
    res.type("html").send(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <title>产品资料 · OrthDatabase</title><link rel="icon" href="/ops/nhsa/assets/english-short-light.svg">
      <link rel="stylesheet" href="/ops/nhsa/assets/nhsa.css"><script src="/ops/nhsa/assets/product-materials.js" defer></script>
      </head><body><div id="product-materials-root" data-application-origin="${applicationOrigin?.origin ?? ""}">
        <p role="status">正在加载产品资料…</p></div></body></html>`);
  });

  for (const [path, title] of [["master", "医保通用分类主数据"], ["options", "品规选项治理"]]) {
    router.get("/" + path, async (req, res) => {
      if (!await requestApi(req, res, "catalog-fields")) return;
      res.set("Content-Security-Policy", operationsCsp.replace(
        "style-src 'unsafe-inline'", "style-src 'self' 'unsafe-inline'; img-src 'self'"
      ));
      res.type("html").send(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <title>${title} · OrthDatabase</title><link rel="icon" href="/ops/nhsa/assets/english-short-light.svg">
        <link rel="stylesheet" href="/ops/nhsa/assets/nhsa.css"><script src="/ops/nhsa/assets/catalog-fields.js" defer></script>
        </head><body><div id="catalog-fields-root" data-page="${path}" data-application-origin="${applicationOrigin?.origin ?? ""}">
          <p role="status">正在加载${title}…</p></div></body></html>`);
    });
  }

  router.all(/^\/(nhsa|udi|associations|master|options|materials|policies|file-index|replay|feedback)\/data\/([a-z0-9._/-]{1,150})$/, async (req, res) => {
    const [source, path] = [req.params[0], req.params[1]];
    const isNhsa = source === "nhsa";
    const archiveDownload = (source === "replay" && path.startsWith("stream/") && path.includes("/files/")) ||
      (source === "udi" && path.startsWith("source-releases/batches/") && path.endsWith("/archive"));
    const udiSource = source === "udi" && (path === "source-releases" || path.startsWith("source-releases/"));
    const allowed = isNhsa
      ? /^(batches(?:\/[a-f0-9-]{36}(?:\/(?:original|confirm|readback))?)?|records(?:\/[a-f0-9-]{36}\.\d{1,7})?|facets|preflight)$/
      : source === "feedback" ? /^items(?:\/[a-f0-9-]{36}(?:\/status)?)?$/
      : source === "replay" ? /^(?:batches(?:\/[a-f0-9]{64}(?:\/(?:rows(?:\/\d{1,8})?|originals\/[a-z0-9_-]{1,64}))?)?|stream\/batches(?:\/[a-f0-9]{64}(?:\/(?:rows(?:\/\d{1,10})?|files\/(?:source|manifest|records)))?)?)$/
      : source === "master" ? /^(?:products|summaries|matches\/hc_[a-f0-9]{32}(?:\/publish)?)$/
      : source === "options" ? /^(?:products|specifications\/hc_[a-f0-9]{32}(?:\/(?:publish|original|governed))?)$/
      : source === "file-index" ? /^(?:policy(?:\/[a-f0-9-]{36}(?:\/run)?)?|collected(?:\/[a-f0-9-]{36}(?:\/(?:run|original))?)?)$/
      : source === "policies" ? /^versions(?:\/[a-f0-9-]{36}(?:\/(?:convert|publish|assessment|withdraw|original|attachments\/[a-f0-9-]{36}))?)?$/
      : source === "materials" ? /^(?:targets(?:\/(?:hc|udi)_[a-f0-9]{32})?|submissions(?:\/[a-f0-9-]{36}\/(?:publish|reject|file))?)$/
      : source === "associations" ? /^matters(?:\/(?:hc|raw|udi)_[a-f0-9]{32}(?:\/decision)?)?$/
      : udiSource ? /^source-releases(?:\/(?:head|history|preview|rollback|versions\/[a-f0-9-]{36}|batches(?:\/[a-f0-9-]{36}(?:\/(?:rows(?:\/\d{1,5}\/\d{1,6})?|origins\/\d{1,18}\/archive))?)?))?$/
      : /^(batches(?:\/[a-f0-9-]{36}(?:\/(?:original|archive))?)?|records(?:\/[a-f0-9-]{36}\.\d{1,6}(?:\/confirm)?)?|facets|preflight|originals\/[a-f0-9]{64})$/;
    if (!allowed.test(path)) { res.sendStatus(404); return; }
    const policyPost = source === "policies" && (path === "versions"
      ? req.method === "POST" : /\/(?:convert|assessment|withdraw)$/.test(path));
    const indexPost = source === "file-index" && (path.endsWith("/run") || (path === "collected" && req.method === "POST"));
    const feedbackPost = source === "feedback" && path.endsWith("/status");
    const sourcePost = udiSource && (path.endsWith("/preview") || path.endsWith("/rollback") ||
      (path === "source-releases" && req.method === "POST"));
    const post = sourcePost || feedbackPost || indexPost || policyPost || path === "submissions" || path.endsWith("/reject") || path === "preflight" || path.endsWith("/confirm") || path.endsWith("/readback") || path.endsWith("/decision") || path.endsWith("/publish");
    const put = path.startsWith("originals/");
    const method = req.method;
    if (post ? method !== "POST" : put ? method !== "PUT" : !["GET", "HEAD"].includes(method)) {
      res.sendStatus(405);
      return;
    }
    const contentType = post ? "application/json" : put ? "application/zip" : null;
    if (contentType && !req.is(contentType)) { res.sendStatus(415); return; }
    const headers = new Headers();
    const authorization = req.get("authorization");
    if (authorization) headers.set("authorization", authorization);
    if (contentType) headers.set("content-type", contentType);
    const download = new AbortController();
    if (archiveDownload) {
      res.once("close", () => download.abort());
      for (const name of ["range", "if-range"]) {
        const value = req.get(name);
        if (value) headers.set(name, value);
      }
    }
    const upstream = source === "master" || source === "options" ? "catalog-fields" : source;
    const url = new URL(upstream + "/" + path, api);
    url.search = new URL(req.originalUrl, "http://operations.invalid").search;
    const request: RequestInit & { duplex?: "half" } = {
      headers, method, redirect: "error", signal: archiveDownload ? download.signal : AbortSignal.timeout(put || post ? 240_000 : 30_000)
    };
    if (contentType) {
      request.body = Readable.toWeb(req) as ReadableStream<Uint8Array>;
      request.duplex = "half";
    }
    const response = await fetch(url, request);
    for (const name of ["content-type", "content-disposition", "www-authenticate"]) {
      const value = response.headers.get(name);
      if (value) res.set(name, value);
    }
    if (archiveDownload) {
      for (const name of ["accept-ranges", "content-range", "content-length", "etag", "last-modified"]) {
        const value = response.headers.get(name);
        if (value) res.set(name, value);
      }
    }
    if (source === "replay" || (source === "materials" && path.endsWith("/file")) ||
        (source === "file-index" && path.endsWith("/original")) ||
        (source === "policies" && (path.endsWith("/original") || path.includes("/attachments/")))) {
      for (const name of ["content-security-policy", "cross-origin-resource-policy"]) {
        const value = response.headers.get(name);
        if (value) res.set(name, value);
      }
    }
    res.status(response.status);
    if (response.body && method !== "HEAD") await pipeline(response.body, res);
    else res.end();
  });

  router.get("/", async (req, res) => {
    const response = await requestApi(req, res, "candidates");
    if (response) res.type("html").send(queuePage(await response.json(), true));
  });
  const safePriceId = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
  router.get("/prices", (req, res) => {
    const priceId = typeof req.query.price_id === "string" ? req.query.price_id.trim() : "";
    if (safePriceId.test(priceId)) res.redirect(303, "/ops/prices/" + priceId + "/origin");
    else res.status(400).type("text").send("请核对价格 ID。");
  });
  router.get("/prices/:publishedId/origin", async (req, res) => {
    const { publishedId } = req.params;
    if (!safePriceId.test(publishedId)) { res.sendStatus(404); return; }
    const response = await requestApi(req, res, `prices/${publishedId}/origin`);
    if (response) res.type("html").send(priceOriginPage(await response.json()));
  });
  router.get("/catalog-replays/:replayId/sources/supply", async (req, res) => {
    if (!/^[a-f0-9]{64}$/.test(req.params.replayId)) { res.sendStatus(404); return; }
    const response = await requestApi(req, res, `catalog-replays/${req.params.replayId}/sources/supply`);
    if (!response) return;
    await download(req, res, response);
  });
  router.get("/sources", async (req, res) => {
    const response = await requestApi(req, res, "sources");
    if (response) res.type("html").send(sourcesPage(await response.json()));
  });
  router.get("/tasks", async (req, res) => {
    const response = await requestApi(req, res, "tasks");
    if (response) res.type("html").send(tasksPage(await response.json()));
  });
  router.param("priceId", (_req, res, next, id: string) => {
    if (/^aj_[a-f0-9]{32}$/.test(id)) next();
    else res.sendStatus(404);
  });
  router.get("/candidates/:priceId", async (req, res) => {
    const { priceId } = req.params;
    const response = await requestApi(req, res, `candidates/${priceId}`);
    if (!response) return;
    const candidate: ReviewCandidate = await response.json();
    const publishedId = publishedPriceId(candidate);
    const publicPriceUrl = applicationOrigin ? new URL(`/api/v1/prices/${publishedId}`, applicationOrigin).href : null;
    res.type("html").send(candidatePage(candidate, publicPriceUrl));
  });
  router.get("/candidates/:priceId/:document", async (req, res) => {
    const { priceId, document } = req.params;
    if (document !== "attachment" && document !== "supply") {
      res.sendStatus(404);
      return;
    }
    const response = await requestApi(req, res, `candidates/${priceId}/${document}`);
    if (!response) return;
    await download(req, res, response);
  });
  for (const action of ["review", "publish"]) {
    router.post(`/candidates/:priceId/${action}`, async (req, res) => {
      const response = await requestApi(req, res, `candidates/${req.params.priceId}/${action}`);
      if (response) res.sendStatus(response.status);
    });
  }
  app.use("/ops", router);

  const handleError: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    if (error.status === 400 || error.status === 404) {
      res.sendStatus(error.status);
      return;
    }
    console.error(error);
    res.status(502).type("text").send("治理 API 暂时不可用，请稍后重试。");
  };
  app.use(handleError);
  return app;
}
