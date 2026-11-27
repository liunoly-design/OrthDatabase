ALTER TABLE orth_governance.survey_check ADD COLUMN notice jsonb;

ALTER TABLE orth_governance.survey_check ADD CONSTRAINT survey_notice_keeps_attachment_gap CHECK (
    notice IS NULL OR (
        outcome = 'needs_follow_up' AND monitor_run_id IS NULL
        AND jsonb_typeof(notice) = 'object'
        AND notice #>> '{product_list,availability}' = 'platform_reference_only'
        AND octet_length(notice #>> '{product_list,version}') BETWEEN 1 AND 128
        AND octet_length(source_url) <= 1800
    ) IS TRUE
);

CREATE UNIQUE INDEX survey_notice_identity ON orth_governance.survey_check
    (province_code, round_id, source_url, (notice #>> '{product_list,version}'))
    WHERE notice IS NOT NULL;

CREATE OR REPLACE VIEW orth_governance.survey_task_status AS
SELECT task.*,
    CASE WHEN latest.check_id IS NULL THEN 'unverified'
         WHEN latest.outcome IN ('found', 'no_public_material') THEN 'verified'
         ELSE 'gap' END AS status,
    to_jsonb(latest) AS latest_check
FROM orth_governance.survey_task AS task
LEFT JOIN LATERAL (
    SELECT checked.*, run.version_id AS monitor_version_id, run.notice_sha256 AS monitor_notice_sha256
    FROM orth_governance.survey_check AS checked
    LEFT JOIN orth_governance.monitor_run AS run ON run.run_id = checked.monitor_run_id
    WHERE (checked.province_code, checked.round_id) = (task.province_code, task.round_id)
    ORDER BY checked.checked_at DESC, checked.recorded_at DESC, checked.check_id DESC LIMIT 1
) AS latest ON true;
