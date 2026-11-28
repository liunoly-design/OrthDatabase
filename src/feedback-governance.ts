import express, { type ErrorRequestHandler } from "express";
import type { Pool } from "pg";
import {
  feedbackCustomerPath, feedbackId, feedbackKinds, feedbackNoteLimit, feedbackReviewPath, feedbackStatuses,
  type FeedbackDetail, type FeedbackSummary
} from "./feedback-contract.ts";

const pageSize = 20;

export function createFeedbackGovernance(pool: Pool, operator: string) {
  const router = express.Router();
  router.get("/", (_req, res) => { res.sendStatus(204); });
  router.get("/items", async (req, res) => {
    const { kind, status, after } = req.query;
    if ((kind !== undefined && (typeof kind !== "string" || !Object.hasOwn(feedbackKinds, kind))) ||
      (status !== undefined && (typeof status !== "string" || !Object.hasOwn(feedbackStatuses, status))) ||
      (after !== undefined && (typeof after !== "string" || !feedbackId.test(after)))) {
      res.status(400).json({ error: "invalid_feedback_filter" });
      return;
    }
    const { rows } = await pool.query<FeedbackSummary>(`
      SELECT feedback.id, feedback.kind, feedback.submitted_at, coalesce(audit.status, 'open') AS status
      FROM orth_governance.customer_feedback_v1 AS feedback
      LEFT JOIN LATERAL (
        SELECT status FROM orth_governance.customer_feedback_audit AS audit WHERE audit.feedback_id = feedback.id
        ORDER BY revision DESC LIMIT 1
      ) AS audit ON true
      WHERE ($1::text IS NULL OR feedback.kind = $1)
        AND ($2::text IS NULL OR coalesce(audit.status, 'open') = $2)
        AND ($3::uuid IS NULL OR (feedback.submitted_at, feedback.id) < (
          SELECT submitted_at, id FROM orth_governance.customer_feedback_v1 WHERE id = $3
        ))
      ORDER BY feedback.submitted_at DESC, feedback.id DESC LIMIT $4
    `, [kind ?? null, status ?? null, after ?? null, pageSize + 1]);
    const items = rows.slice(0, pageSize);
    res.json({ items, next: rows.length > pageSize ? items.at(-1)?.id : null });
  });
  router.param("id", (_req, res, next, id: string) => {
    if (feedbackId.test(id)) next();
    else res.status(404).json({ error: "feedback_not_found" });
  });
  router.get("/items/:id", async (req, res) => {
    const { rows: [detail] } = await pool.query<Omit<FeedbackDetail, "review_path" | "customer_path">>(`
      SELECT feedback.*, coalesce((history->0->>'status'), 'open') AS status,
          coalesce((history->0->>'revision')::integer, 0) AS revision, coalesce(history, '[]') AS history
      FROM orth_governance.customer_feedback_v1 AS feedback
      CROSS JOIN LATERAL (
        SELECT jsonb_agg(to_jsonb(audit) - 'feedback_id' ORDER BY revision DESC) AS history
        FROM orth_governance.customer_feedback_audit AS audit WHERE audit.feedback_id = feedback.id
      ) AS audit
      WHERE feedback.id = $1
    `, [req.params.id]);
    if (!detail) {
      res.status(404).json({ error: "feedback_not_found" });
      return;
    }
    res.json({
      ...detail, customer_path: feedbackCustomerPath(detail.context), review_path: feedbackReviewPath(detail.context)
    } satisfies FeedbackDetail);
  });
  router.post("/items/:id/status", express.json({ limit: "8kb", inflate: false }), async (req, res) => {
    const { status, note, revision } = req.body ?? {};
    if (typeof status !== "string" || !Object.hasOwn(feedbackStatuses, status) ||
      typeof revision !== "number" || !Number.isInteger(revision) || revision < 0 || revision >= 2147483647 ||
      typeof note !== "string" || !note.trim() || note.length > feedbackNoteLimit || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(note)) {
      res.status(400).json({ error: "invalid_feedback_status" });
      return;
    }
    const { rows: [result] } = await pool.query<{ outcome: string }>(
      "SELECT orth_governance.record_feedback_status($1, $2, $3, $4, $5) AS outcome",
      [req.params.id, revision, status, note.trim(), operator]
    );
    if (result.outcome === "missing") res.status(404).json({ error: "feedback_not_found" });
    else if (result.outcome === "conflict") res.status(409).json({ error: "feedback_status_conflict" });
    else res.sendStatus(204);
  });
  const handleError: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if ([400, 413, 415].includes(error.status)) {
      res.status(error.status).json({ error: "invalid_feedback_status" });
      return;
    }
    console.error("Feedback governance unavailable", { code: error.code ?? "unknown" });
    res.status(503).json({ error: "feedback_unavailable" });
  };
  router.use(handleError);
  return router;
}
