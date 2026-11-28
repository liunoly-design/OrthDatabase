import express from "express";
import type { Pool } from "pg";
import { httpsUrl, list, object, parseDate, requiredText } from "./governance-input.ts";
import { monitoredSource } from "./monitor-source.ts";

const outcomes = ["found", "no_public_material", "access_restricted", "needs_follow_up"];
const scopeTypes = ["city", "county", "hospital"];
const statuses = ["unverified", "verified", "gap"];

function identifier(input: unknown, field: string) {
  const value = requiredText(input, field);
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)) throw new Error(`${field} 无效`);
  return value;
}

function surveyEvidence(input: unknown) {
  const evidence = object(input, "evidence");
  const digest = evidence.sha256 === undefined ? undefined : requiredText(evidence.sha256, "sha256");
  if (digest && !/^[a-f0-9]{64}$/.test(digest)) throw new Error("sha256 无效");
  return {
    title: requiredText(evidence.title, "title"), url: httpsUrl(evidence.url, "url"),
    locator: requiredText(evidence.locator, "locator"), ...(digest ? { sha256: digest } : {})
  };
}

function checkedTime(input: unknown) {
  const checkedAt = requiredText(input, "checked_at");
  const time = new Date(checkedAt);
  const canonical = Number.isNaN(time.valueOf()) ? "" : time.toISOString();
  if ((checkedAt !== canonical && checkedAt !== canonical.replace(/\.000Z$/, "Z")) || time.valueOf() > Date.now()) {
    throw new Error("checked_at 须为已发生的 UTC 时间，格式如 2024-10-20T09:30:00Z");
  }
  return canonical;
}

function surveyCheck(input: unknown) {
  const body = object(input, "check");
  const outcome = requiredText(body.outcome, "outcome");
  if (!outcomes.includes(outcome)) throw new Error("outcome 无效");
  const evidence = list(body.evidence ?? [], "evidence", surveyEvidence);
  const runId = body.monitor_run_id === undefined ? null : identifier(body.monitor_run_id, "monitor_run_id");
  if (outcome === "found" && !evidence.length && !runId) throw new Error("找到公开资料时须关联原始证据或巡查任务");
  return {
    checkedAt: checkedTime(body.checked_at), outcome, evidence, runId,
    sourceUrl: httpsUrl(body.source_url, "source_url"), sourceTitle: requiredText(body.source_title, "source_title"),
    summary: requiredText(body.summary, "summary")
  };
}

function parsePlatformNotice(input: unknown) {
  const body = object(input, "notice");
  const material = object(body.product_list, "product_list");
  if (material.availability !== "platform_reference_only" || material.url !== undefined ||
      body.outcome !== undefined || body.monitor_run_id !== undefined) {
    throw new Error("此入口登记公开公告与公告页外的清单指向");
  }
  const url = new URL(httpsUrl(body.source_url, "source_url"));
  url.hash = "";
  const sourceUrl = url.href;
  const version = requiredText(material.version, "product_list.version");
  if (Buffer.byteLength(sourceUrl) > 1800 || Buffer.byteLength(version) > 128) {
    throw new Error("公告地址或清单版次过长");
  }
  const announcedOn = parseDate(body.announced_on, "announced_on");
  if (!announcedOn) throw new Error("公告发布日期必填");
  const sourceTitle = requiredText(body.source_title, "source_title");
  const locator = requiredText(body.notice_locator, "notice_locator");
  return {
    checkedAt: checkedTime(body.checked_at), sourceUrl, sourceTitle,
    evidence: [{ title: sourceTitle, url: sourceUrl, locator }],
    notice: {
      publisher: requiredText(body.publisher, "publisher"),
      announced_on: announcedOn, effective_from: parseDate(body.effective_from ?? null, "effective_from"),
      locator, product_list: {
        version, availability: material.availability, locator: requiredText(material.locator, "product_list.locator")
      }
    }
  };
}

function surveyLead(input: unknown) {
  const body = object(input, "lead");
  const scope = requiredText(body.scope_type, "scope_type");
  if (!scopeTypes.includes(scope)) throw new Error("scope_type 无效");
  return {
    scope, name: requiredText(body.scope_name, "scope_name"),
    checkId: identifier(body.check_id, "check_id"), evidence: surveyEvidence(body.evidence)
  };
}

export function createSurveyRouter(pool: Pool, operator: string) {
  const router = express.Router();
  router.use(express.json({ limit: "48kb" }));

  router.get("/tasks", async (req, res) => {
    const { province_code: province, round_id: round, status } = req.query;
    if ((province !== undefined && (typeof province !== "string" || !/^\d{2}$/.test(province))) ||
        (round !== undefined && (typeof round !== "string" || round.length > 100)) ||
        (status !== undefined && (typeof status !== "string" || !statuses.includes(status)))) {
      res.status(400).json({ error: "invalid_filter" });
      return;
    }
    const { rows } = await pool.query(`
      SELECT * FROM orth_governance.survey_task_status
      WHERE ($1::text IS NULL OR province_code = $1) AND ($2::text IS NULL OR round_id = $2)
        AND ($3::text IS NULL OR status = $3)
      ORDER BY province_code, round_id
    `, [province ?? null, round ?? null, status ?? null]);
    res.json(rows);
  });
  router.get("/tasks/:province/:round", async (req, res) => {
    const values = [req.params.province, req.params.round];
    const { rows: [task] } = await pool.query(`
      SELECT task.*, history.checks, leads.items AS leads
      FROM orth_governance.survey_task_status AS task
      CROSS JOIN LATERAL (
        SELECT coalesce(jsonb_agg(to_jsonb(checked) || jsonb_build_object(
            'monitor_version_id', run.version_id, 'monitor_notice_sha256', run.notice_sha256)
            ORDER BY checked.checked_at DESC, checked.recorded_at DESC, checked.check_id DESC), '[]') AS checks
        FROM orth_governance.survey_check AS checked
        LEFT JOIN orth_governance.monitor_run AS run ON run.run_id = checked.monitor_run_id
        WHERE (checked.province_code, checked.round_id) = (task.province_code, task.round_id)
      ) AS history
      CROSS JOIN LATERAL (
        SELECT coalesce(jsonb_agg(lead ORDER BY lead.recorded_at DESC, lead.lead_id DESC), '[]') AS items
        FROM orth_governance.survey_lead AS lead
        WHERE (lead.province_code, lead.round_id) = (task.province_code, task.round_id)
      ) AS leads
      WHERE (task.province_code, task.round_id) = ($1, $2)
    `, values);
    if (task) res.json(task);
    else res.status(404).json({ error: "survey_task_not_found" });
  });
  router.post("/tasks/:province/:round/checks", async (req, res) => {
    let check;
    try {
      check = surveyCheck(req.body);
    } catch (error) {
      res.status(400).json({ error: "invalid_survey_check", message: (error as Error).message });
      return;
    }
    const { province, round } = req.params;
    if (check.runId) {
      const { rows: [run] } = await pool.query(`
        SELECT status, version_id FROM orth_governance.monitor_run
        WHERE run_id = $1 AND source_id = $2 AND finished_at IS NOT NULL
      `, [check.runId, monitoredSource.source_id]);
      if (province !== monitoredSource.province_code || round !== monitoredSource.round_id || check.sourceUrl !== monitoredSource.notice_url ||
          !run || (check.outcome === "found" && (run.status !== "succeeded" || !run.version_id))) {
        res.status(400).json({ error: "invalid_monitor_reference" });
        return;
      }
    }
    const { rows: [created] } = await pool.query(`
      INSERT INTO orth_governance.survey_check
        (province_code, round_id, recorded_by, checked_at, outcome, source_url, source_title, summary, evidence, monitor_run_id)
      SELECT province_code, round_id, $3, $4, $5, $6, $7, $8, $9, $10
      FROM orth_governance.survey_task WHERE (province_code, round_id) = ($1, $2)
      RETURNING check_id
    `, [province, round, operator, check.checkedAt, check.outcome, check.sourceUrl, check.sourceTitle,
      check.summary, JSON.stringify(check.evidence), check.runId]);
    if (created) res.status(201).json(created);
    else res.status(404).json({ error: "survey_task_not_found" });
  });
  router.post("/tasks/:province/:round/notices", async (req, res) => {
    let entry;
    try {
      entry = parsePlatformNotice(req.body);
    } catch (error) {
      res.status(400).json({ error: "invalid_survey_notice", message: (error as Error).message });
      return;
    }
    const { province, round } = req.params;
    const { rows: [created] } = await pool.query<{ check_id: string }>(`
      INSERT INTO orth_governance.survey_check
        (province_code, round_id, recorded_by, checked_at, source_url, source_title, outcome, summary, evidence, notice)
      SELECT province_code, round_id, $3, $4, $5, $6, 'needs_follow_up',
             '公告页已检查，公告引用的清单与价格待核验。', $7, $8
      FROM orth_governance.survey_task WHERE (province_code, round_id) = ($1, $2)
      ON CONFLICT (province_code, round_id, source_url, (notice #>> '{product_list,version}'))
        WHERE notice IS NOT NULL DO NOTHING
      RETURNING check_id
    `, [province, round, operator, entry.checkedAt, entry.sourceUrl, entry.sourceTitle,
      JSON.stringify(entry.evidence), entry.notice]);
    if (created) {
      res.status(201).json(created);
      return;
    }
    const { rows: [existing] } = await pool.query<{ check_id: string; same_notice: boolean }>(`
      SELECT check_id, source_title = $5 AND notice = $6::jsonb AS same_notice
      FROM orth_governance.survey_check
      WHERE (province_code, round_id, source_url, notice #>> '{product_list,version}') = ($1, $2, $3, $4)
        AND notice IS NOT NULL
    `, [province, round, entry.sourceUrl, entry.notice.product_list.version, entry.sourceTitle, entry.notice]);
    if (!existing) res.status(404).json({ error: "survey_task_not_found" });
    else if (!existing.same_notice) res.status(409).json({ error: "survey_notice_conflict", check_id: existing.check_id,
      message: "同一公告和清单版次的登记内容不同，请核对历史记录。" });
    else res.json({ check_id: existing.check_id });
  });
  router.post("/tasks/:province/:round/leads", async (req, res) => {
    let lead;
    try {
      lead = surveyLead(req.body);
    } catch (error) {
      res.status(400).json({ error: "invalid_survey_lead", message: (error as Error).message });
      return;
    }
    const { rows: [created] } = await pool.query(`
      INSERT INTO orth_governance.survey_lead
        (province_code, round_id, check_id, recorded_by, scope_type, scope_name, evidence)
      SELECT province_code, round_id, check_id, $4, $5, $6, $7 FROM orth_governance.survey_check
      WHERE (province_code, round_id, check_id) = ($1, $2, $3) RETURNING lead_id
    `, [req.params.province, req.params.round, lead.checkId, operator, lead.scope, lead.name, lead.evidence]);
    if (created) res.status(201).json(created);
    else res.status(404).json({ error: "survey_check_not_found" });
  });
  return router;
}
