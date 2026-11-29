import express, { type ErrorRequestHandler } from "express";
import { isIP } from "node:net";
import type { Pool } from "pg";
import {
  feedbackEvidenceLimit, feedbackId, feedbackKinds, feedbackMessageLimit, feedbackPriceId, feedbackSearchPaths,
  type FeedbackContext, type FeedbackSearchPage
} from "../feedback-contract.ts";
import { parseWebFilters, webFilterNames } from "./catalog-web-query.ts";
import { productFilters } from "./catalog-product-query.ts";
import { systemFilters } from "./catalog-system-query.ts";
import { quoteSearchConditions } from "./price-query.ts";

const searchContext = {
  catalog: { fields: ["q", "kind", "region", "after", "before", "page", ...webFilterNames], parse: parseWebFilters },
  systems: { fields: ["q", "namespace", "status", "after"], parse: systemFilters },
  products: { fields: ["q", "namespace", "kind", "after"], parse: productFilters },
  quotes: { fields: ["q", "round_id", "object", "region", "sports_basis", "after"], parse: quoteSearchConditions }
};
const exactKeys = (value: object, allowed: readonly string[]) => Object.keys(value).every(key => allowed.includes(key));
const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const noControls = /^[^\x00-\x1f\x7f]*$/;
const noteText = /^[^\x00-\x08\x0b\x0c\x0e-\x1f\x7f]*$/;
const loneSurrogate = /[\uD800-\uDFFF]/u;

function text(value: unknown, limit: number) {
  return typeof value === "string" && value.length <= limit && noteText.test(value) &&
    !loneSurrogate.test(value) ? value.trim() : null;
}

export function parseFeedbackContext(value: unknown): FeedbackContext | null {
  if (!object(value) || typeof value.page !== "string") return null;
  const { page, price_id } = value;
  if (page === "price" || page === "catalog-price" || page === "price-code") {
    if (!exactKeys(value, ["page", "price_id"]) || typeof price_id !== "string") return null;
    const valid = page === "price-code" ? price_id.trim() && price_id.length <= 200 && noControls.test(price_id) &&
      !loneSurrogate.test(price_id) && price_id !== "." && price_id !== ".." : feedbackPriceId.test(price_id);
    return valid ? { page, price_id } : null;
  }
  if (!Object.hasOwn(feedbackSearchPaths, page) || !exactKeys(value, ["page", "filters"]) || !object(value.filters)) return null;
  const searchPage = page as FeedbackSearchPage;
  const { fields, parse } = searchContext[searchPage];
  const filters: Record<string, string> = {};
  for (const [key, filter] of Object.entries(value.filters)) {
    if (!fields.includes(key) || typeof filter !== "string" || !noControls.test(filter) || loneSurrogate.test(filter) ||
      (key === "page" && !/^[1-9]\d{0,6}$/.test(filter))) return null;
    filters[key] = filter;
  }
  return parse(filters) ? { page: searchPage, filters } : null;
}

export function createFeedbackIntake(pool: Pool) {
  const router = express.Router();
  router.post("/", express.json({ limit: "48kb", inflate: false }), async (req, res) => {
    if (!req.is("application/json")) {
      res.status(415).json({ error: "json_required" });
      return;
    }
    const body: unknown = req.body;
    if (!object(body) || !exactKeys(body, ["id", "kind", "context", "message", "evidence"])) {
      res.status(400).json({ error: "invalid_feedback" });
      return;
    }
    const { id, kind } = body;
    const message = text(body.message, feedbackMessageLimit);
    const evidence = body.evidence === undefined ? "" : text(body.evidence, feedbackEvidenceLimit);
    const context = parseFeedbackContext(body.context);
    if (typeof id !== "string" || !feedbackId.test(id) || typeof kind !== "string" ||
      !Object.hasOwn(feedbackKinds, kind) || !message || evidence === null || !context) {
      res.status(400).json({ error: "invalid_feedback" });
      return;
    }

    const address = req.ip ?? "";
    if (!isIP(address)) {
      res.status(503).json({ error: "feedback_unavailable" });
      return;
    }
    const { rows: [receipt] } = await pool.query<{ outcome: string }>(
      "SELECT orth_app.receive_feedback($1, $2, $3, $4, $5, $6) AS outcome",
      [id, kind, context, message, evidence || null, address]
    );
    if (receipt.outcome === "rate_limited") {
      res.set("Retry-After", String(3600 - Math.floor(Date.now() / 1000) % 3600))
        .status(429).json({ error: "feedback_limit" });
    } else if (receipt.outcome === "conflict") {
      res.status(409).json({ error: "feedback_conflict" });
    } else if (receipt.outcome === "price_not_found") {
      res.status(422).json({ error: "price_not_found" });
    } else {
      res.status(receipt.outcome === "created" ? 201 : 200).json({ received: true });
    }
  });
  const handleError: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if ([400, 413, 415].includes(error.status)) {
      res.status(error.status).json({ error: "invalid_feedback" });
      return;
    }
    console.error("Feedback intake unavailable", { code: error.code ?? "unknown" });
    res.status(503).json({ error: "feedback_unavailable" });
  };
  router.use(handleError);
  return router;
}
