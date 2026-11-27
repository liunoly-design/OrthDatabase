import { fileURLToPath } from "node:url";
import { pipeline } from "node:stream/promises";
import express from "express";
import type { ErrorRequestHandler, Request, Response } from "express";
import { monitorActions, monitorPage, monitorRunPage, monitorVersionPage } from "./operations/monitor-page.ts";
import { surveyNoticeActions, surveyTaskPage, surveyTasksPage } from "./operations/survey-page.ts";
import { publishedPriceId, type ReviewCandidate } from "./price-store.ts";
import { candidatePage, queuePage, sourcesPage, tasksPage, workbenchScript } from "./workbench.ts";

export function createOperationsWeb(api: URL, applicationOrigin?: URL) {
  const app = express();
  const router = express.Router();

  app.disable("x-powered-by");
  app.use((_req, res, next) => {
    const brandedPage = _req.path.startsWith("/ops/monitor") || _req.path.startsWith("/ops/survey");
    res.set({
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; script-src 'self'; connect-src 'self'; " + (brandedPage ? "img-src 'self'; " : "") +
        "style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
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

  router.get("/", async (req, res) => {
    const response = await requestApi(req, res, "candidates");
    if (response) res.type("html").send(queuePage(await response.json(), true));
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
    if (error.status === 400) {
      res.sendStatus(400);
      return;
    }
    console.error(error);
    res.status(502).type("text").send("治理 API 暂时不可用，请稍后重试。");
  };
  app.use(handleError);
  return app;
}
