CREATE TABLE orth_catalog.udi_source_release (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    predecessor uuid REFERENCES orth_catalog.udi_source_release(id),
    batch_id uuid NOT NULL UNIQUE REFERENCES orth_governance.udi_batch(id),
    scope text NOT NULL CHECK (scope = 'sample'),
    operator_name text NOT NULL CHECK (btrim(operator_name) <> ''),
    note text NOT NULL CHECK (btrim(note) <> ''),
    receipt jsonb NOT NULL,
    published_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE orth_catalog.udi_source_head (
    scope text PRIMARY KEY CHECK (scope = 'sample'),
    release_id uuid NOT NULL REFERENCES orth_catalog.udi_source_release(id)
);
CREATE TABLE orth_catalog.udi_source_member (
    release_id uuid NOT NULL REFERENCES orth_catalog.udi_source_release(id),
    record_key text NOT NULL,
    batch_id uuid NOT NULL,
    ordinal integer NOT NULL,
    PRIMARY KEY (release_id, record_key),
    FOREIGN KEY (batch_id, ordinal) REFERENCES orth_governance.udi_record(batch_id, ordinal)
);

CREATE FUNCTION orth_catalog.udi_source_compare(candidate uuid, baseline uuid)
RETURNS TABLE (ordinal integer, record_key text, outcome text, review_associations boolean)
LANGUAGE sql STABLE SET search_path TO pg_catalog, pg_temp AS $$
    WITH incoming AS (
        SELECT r.*, r.raw->>'deviceRecordKey' AS key,
            count(*) OVER (PARTITION BY r.raw->>'deviceRecordKey') AS key_count
        FROM orth_governance.udi_record r WHERE r.batch_id = candidate
    ), compared AS (
        SELECT n.ordinal, n.key, n.raw, p.raw AS previous_raw,
            CASE
                WHEN n.business IS NULL OR n.issues <> '[]'::jsonb OR n.key IS NULL THEN 'failed'
                WHEN n.key_count > 1 THEN 'conflict'
                WHEN p.batch_id IS NULL THEN 'added'
                WHEN (n.version_order, n.correction_order) < (p.version_order, p.correction_order) THEN 'older'
                WHEN (n.version_order, n.correction_order) > (p.version_order, p.correction_order) THEN 'changed'
                WHEN n.raw = p.raw THEN 'duplicate'
                ELSE 'conflict'
            END AS outcome
        FROM incoming n
        LEFT JOIN orth_catalog.udi_source_member m ON m.release_id = baseline AND m.record_key = n.key
        LEFT JOIN orth_governance.udi_record p ON (p.batch_id, p.ordinal) = (m.batch_id, m.ordinal)
    )
    SELECT c.ordinal, c.key, c.outcome,
        c.outcome = 'changed' AND EXISTS (
            SELECT 1
            FROM unnest(ARRAY['zxxsdycpbs','cpbsbmtxmc','zczbhhzbapzbh','ylqxzcrbarmc','tyshxydm','ggxh',
                'ybbm','packingList','packingInfoList','zxxsdyzsydydsl','tsrq']) AS f(field)
            WHERE c.raw->f.field IS DISTINCT FROM c.previous_raw->f.field
        )
    FROM compared c ORDER BY c.ordinal
$$;

CREATE FUNCTION orth_catalog.udi_source_receipt(candidate uuid, baseline uuid)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $$
    WITH compared AS (
        SELECT * FROM orth_catalog.udi_source_compare(candidate, baseline)
    ), tallied AS (
        SELECT kinds.outcome, count(compared.outcome) AS amount
        FROM unnest(ARRAY['added','changed','duplicate','older','conflict','failed']) AS kinds(outcome)
        LEFT JOIN compared USING (outcome)
        GROUP BY kinds.outcome
    )
    SELECT jsonb_build_object(
        'contract_version', 1, 'batch_id', b.id, 'base_release_id', baseline, 'scope', 'sample',
        'selected_count', b.total, 'mapping_version', b.mapping,
        'counts', (SELECT jsonb_object_agg(outcome, amount) FROM tallied),
        'rows', (SELECT coalesce(jsonb_agg(jsonb_build_object('ordinal', c.ordinal,
            'record_key', c.record_key, 'outcome', c.outcome,
            'review_associations', c.review_associations,
            'location', r.location) ORDER BY c.ordinal), '[]'::jsonb)
            FROM compared c JOIN orth_governance.udi_record r ON r.batch_id = b.id AND r.ordinal = c.ordinal)
    )
    FROM orth_governance.udi_batch b
    WHERE b.id = candidate AND b.kind = 'package'
        AND (baseline IS NULL OR EXISTS (SELECT 1 FROM orth_catalog.udi_source_release WHERE id = baseline))
$$;

CREATE FUNCTION orth_catalog.publish_udi_source_sample(candidate uuid, baseline uuid, operator text, review_note text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $$
DECLARE
    current_release uuid;
    accepted uuid;
    result jsonb;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('orthdatabase.udi-source.sample', 0));
    SELECT release_id INTO current_release FROM orth_catalog.udi_source_head WHERE scope = 'sample';
    SELECT id, receipt INTO accepted, result FROM orth_catalog.udi_source_release
        WHERE batch_id = candidate AND id = current_release AND predecessor IS NOT DISTINCT FROM baseline;
    IF FOUND THEN RETURN jsonb_build_object('release_id', accepted, 'receipt', result); END IF;
    IF current_release IS DISTINCT FROM baseline OR EXISTS (
        SELECT 1 FROM orth_catalog.udi_source_release WHERE batch_id = candidate
    ) THEN RETURN NULL; END IF;

    result := orth_catalog.udi_source_receipt(candidate, baseline);
    IF result IS NULL OR (result->>'selected_count')::int = 0 OR
        (result->'counts'->>'failed')::int <> 0 OR (result->'counts'->>'conflict')::int <> 0 THEN
        RETURN NULL;
    END IF;
    INSERT INTO orth_catalog.udi_source_release (predecessor, batch_id, scope, operator_name, note, receipt)
        VALUES (baseline, candidate, 'sample', operator, review_note, result) RETURNING id INTO accepted;

    INSERT INTO orth_catalog.udi_source_member (release_id, record_key, batch_id, ordinal)
        SELECT accepted, m.record_key, m.batch_id, m.ordinal
        FROM orth_catalog.udi_source_member m WHERE m.release_id = baseline AND NOT EXISTS (
            SELECT 1 FROM jsonb_to_recordset(result->'rows') AS r(record_key text, outcome text)
            WHERE r.record_key = m.record_key AND r.outcome = 'changed'
        )
        UNION ALL
        SELECT accepted, r.record_key, candidate, r.ordinal
        FROM jsonb_to_recordset(result->'rows') AS r(record_key text, ordinal int, outcome text)
        WHERE r.outcome IN ('added','changed');

    INSERT INTO orth_catalog.udi_source_head (scope, release_id) VALUES ('sample', accepted)
        ON CONFLICT (scope) DO UPDATE SET release_id = EXCLUDED.release_id;
    RETURN jsonb_build_object('release_id', accepted, 'receipt', result);
END
$$;

CREATE VIEW orth_catalog.udi_source_head_v1 AS
    SELECT scope, release_id FROM orth_catalog.udi_source_head;
CREATE VIEW orth_catalog.udi_source_sample_v1 AS
    SELECT h.release_id, m.record_key, r.business,
        r.correction_order, coalesce(r.raw->>'ybbm', '') AS reported_insurance,
        'udi_' || md5(jsonb_build_array('nmpa', upper(r.business->>'issuer'), r.business->>'di')::text) AS system_id
    FROM orth_catalog.udi_source_head h JOIN orth_catalog.udi_source_member m USING (release_id)
    JOIN orth_governance.udi_record r USING (batch_id, ordinal)
    WHERE h.scope = 'sample';

REVOKE ALL ON FUNCTION orth_catalog.udi_source_compare(uuid, uuid),
    orth_catalog.udi_source_receipt(uuid, uuid),
    orth_catalog.publish_udi_source_sample(uuid, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orth_catalog.udi_source_receipt(uuid, uuid) TO orth_governance, orth_publisher;
GRANT EXECUTE ON FUNCTION orth_catalog.publish_udi_source_sample(uuid, uuid, text, text) TO orth_publisher;
GRANT SELECT ON orth_catalog.udi_source_head_v1, orth_catalog.udi_source_sample_v1 TO orth_application;
