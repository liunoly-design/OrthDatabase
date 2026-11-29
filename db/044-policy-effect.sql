-- Assessments change as evidence is reviewed. The public document and its
-- paragraph identifiers stay pinned to the original version.
CREATE TABLE orth_governance.policy_assessment (
    version_id uuid NOT NULL REFERENCES orth_governance.policy_version(id),
    revision integer NOT NULL CHECK (revision > 0),
    facts jsonb NOT NULL CHECK (jsonb_typeof(facts) = 'object'
        AND jsonb_typeof(facts->'partial_expiries') IS NOT DISTINCT FROM 'array'),
    note text NOT NULL CHECK (length(btrim(note)) BETWEEN 1 AND 500),
    reviewed_by text NOT NULL CHECK (length(btrim(reviewed_by)) > 0),
    reviewed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (version_id, revision)
);

CREATE VIEW orth_catalog.policy_assessment_v1 AS
SELECT v.id AS version_id, assessment.facts
FROM orth_catalog.policy_version_v1 v
CROSS JOIN LATERAL (
    SELECT facts FROM orth_governance.policy_assessment
    WHERE version_id = v.id ORDER BY revision DESC LIMIT 1
) assessment;

CREATE FUNCTION orth_catalog.save_policy_assessment(target uuid, expected_revision integer, assessment jsonb,
    operator_name text, review_note text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $$
DECLARE
    candidate orth_governance.policy_version%ROWTYPE;
    previous_revision integer;
BEGIN
    SELECT * INTO candidate FROM orth_governance.policy_version WHERE id = target FOR UPDATE;
    IF NOT FOUND THEN RETURN 'missing'; END IF;
    IF candidate.state <> 'published' THEN RETURN 'state'; END IF;
    SELECT COALESCE(max(revision), 0) INTO previous_revision FROM orth_governance.policy_assessment WHERE version_id = target;
    IF previous_revision IS DISTINCT FROM expected_revision THEN RETURN 'assessment_changed'; END IF;
    IF EXISTS (
        SELECT 1 FROM jsonb_array_elements(assessment->'partial_expiries') AS entry
        WHERE entry->>'paragraph_id' IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM jsonb_array_elements(candidate.paragraphs) AS part
            WHERE part->>'id' = entry->>'paragraph_id'
        )
    ) THEN RETURN 'assessment_paragraph'; END IF;
    IF EXISTS (
        SELECT 1 FROM (
            SELECT assessment->'forwarded_from' AS ref, true AS forwarding
            UNION ALL
            SELECT entry->'subsequent', false FROM jsonb_array_elements(assessment->'partial_expiries') AS entry
        ) AS related
        WHERE (forwarding AND ref->>'source_url' = candidate.metadata->>'source_url')
        OR (ref->>'version_id' IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM orth_catalog.policy_version_v1 v
            WHERE v.id = (ref->>'version_id')::uuid AND v.id <> target
              AND (NOT forwarding OR v.policy_id <> candidate.policy_id)
              AND v.metadata->>'source_url' = ref->>'source_url'
        ))
    ) THEN RETURN 'assessment_reference'; END IF;
    INSERT INTO orth_governance.policy_assessment (version_id, revision, facts, note, reviewed_by)
    VALUES (target, previous_revision + 1, assessment, review_note, operator_name);
    RETURN 'saved';
END
$$;

REVOKE ALL ON orth_governance.policy_assessment, orth_catalog.policy_assessment_v1 FROM PUBLIC;
REVOKE ALL ON FUNCTION orth_catalog.save_policy_assessment(uuid,integer,jsonb,text,text) FROM PUBLIC;
GRANT SELECT ON orth_governance.policy_assessment TO orth_governance;
GRANT SELECT ON orth_catalog.policy_assessment_v1 TO orth_application;
GRANT EXECUTE ON FUNCTION orth_catalog.save_policy_assessment(uuid,integer,jsonb,text,text) TO orth_publisher;
