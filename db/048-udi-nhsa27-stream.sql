CREATE TABLE orth_governance.identifier_stream_batch (
    batch_id text PRIMARY KEY REFERENCES orth_governance.stream_intake_batch(id),
    kind text NOT NULL CHECK (kind IN ('full', 'incremental', 'page', 'observation', 'coverage', 'reconciliation')),
    next_ordinal integer NOT NULL CHECK (next_ordinal > 0),
    complete boolean NOT NULL DEFAULT false,
    reviewer text,
    review_note text,
    reviewed_at timestamptz
);

CREATE TABLE orth_governance.identifier_stream_record (
    batch_id text NOT NULL REFERENCES orth_governance.identifier_stream_batch(batch_id),
    ordinal integer NOT NULL,
    device_key text,
    di text,
    version_order integer,
    correction_order integer,
    code text CHECK (code ~ '^C[0-9]{26}$'),
    parent_code text CHECK (parent_code ~ '^C[0-9]{19}$'),
    business jsonb,
    issue text,
    PRIMARY KEY (batch_id, ordinal),
    FOREIGN KEY (batch_id, ordinal) REFERENCES orth_governance.stream_intake_row(batch_id, ordinal)
);

CREATE INDEX identifier_stream_device_version ON orth_governance.identifier_stream_record
    (device_key, version_order DESC, correction_order DESC, batch_id, ordinal)
    WHERE version_order IS NOT NULL AND issue IS NULL;
CREATE INDEX identifier_stream_primary_di ON orth_governance.identifier_stream_record (di) WHERE di IS NOT NULL;
CREATE INDEX identifier_stream_code ON orth_governance.identifier_stream_record (code) WHERE code IS NOT NULL;
CREATE INDEX identifier_stream_parent_coverage ON orth_governance.identifier_stream_record (parent_code)
    WHERE business ? 'observed_27_count';
CREATE INDEX identifier_stream_issue ON orth_governance.identifier_stream_record (batch_id, ordinal) WHERE issue IS NOT NULL;

CREATE TABLE orth_catalog.udi_stream_current (
    device_key text PRIMARY KEY,
    system_id text NOT NULL UNIQUE,
    di text NOT NULL,
    package_dis text[] NOT NULL,
    code text,
    business jsonb NOT NULL,
    batch_id text NOT NULL,
    ordinal integer NOT NULL,
    UNIQUE (batch_id, ordinal),
    FOREIGN KEY (batch_id, ordinal) REFERENCES orth_governance.identifier_stream_record(batch_id, ordinal)
);
CREATE INDEX udi_stream_di ON orth_catalog.udi_stream_current (di);
CREATE INDEX udi_stream_packages ON orth_catalog.udi_stream_current USING gin (package_dis);
CREATE INDEX udi_stream_code ON orth_catalog.udi_stream_current (code) WHERE code IS NOT NULL;

CREATE VIEW orth_catalog.udi_stream_v1 AS
SELECT system_id, di, package_dis, business FROM orth_catalog.udi_stream_current;

CREATE VIEW orth_catalog.nhsa_observation_v1 AS
SELECT r.code, r.parent_code, r.business - ARRAY['source_di', 'package_scope', 'package_quantity', 'model_specification'] AS business,
       b.reviewed_at, r.batch_id, r.ordinal
FROM orth_governance.identifier_stream_record r
JOIN orth_governance.identifier_stream_batch b USING (batch_id)
WHERE b.kind = 'observation' AND b.reviewed_at IS NOT NULL AND r.issue IS NULL AND r.code IS NOT NULL;

CREATE VIEW orth_catalog.udi_nhsa_observation_v1 AS
SELECT u.code, jsonb_build_object(
    'code', u.code, 'classification_code', left(u.code, 20), 'aggregate_code', left(u.code, 20),
    'category_code', left(u.code, 7), 'classification', '', 'insurance_name', '',
    'product_name', u.business->>'product_name', 'company', u.business->>'registrant',
    'registration', coalesce(u.business->>'registration', ''), 'model', '',
    'specification', coalesce(u.business->>'model_specification', ''),
    'release_version', s.source->>'version', 'scope', '药监 UDI ZIP 中的医保编码填报',
    'source', u.business->'source', 'status', 'observed'
) AS business, b.reviewed_at, u.batch_id, u.ordinal
FROM orth_catalog.udi_stream_current u
JOIN orth_governance.identifier_stream_batch b USING (batch_id)
JOIN orth_governance.stream_intake_batch s ON s.id = u.batch_id
WHERE u.code IS NOT NULL;

-- Each decision is tied to both original rows. ZIP revisions and newly approved source rows
-- can remove a link from the formal view immediately when they introduce contradictory evidence.
CREATE VIEW orth_governance.identifier_stream_match_v1 AS
SELECT n.batch_id, n.ordinal, n.code, n.di, u.system_id, u.device_key,
       u.batch_id AS udi_batch_id, u.ordinal AS udi_ordinal,
       CASE WHEN n.issue IS NOT NULL THEN n.issue
            WHEN n.di IS NULL THEN '原文未列明确的 UDI-DI'
            WHEN u.di IS NULL THEN '未找到获准发布的最小销售单元 DI'
            WHEN EXISTS (SELECT FROM orth_catalog.udi_stream_current peer
                         WHERE peer.di = n.di AND peer.device_key <> u.device_key)
              THEN '主 DI 对应多个设备键'
            WHEN EXISTS (SELECT FROM orth_catalog.udi_stream_current peer
                         WHERE peer.package_dis @> ARRAY[n.di] AND peer.device_key <> u.device_key)
              THEN '同一 DI 亦列为其他设备的上级包装'
            WHEN u.code IS DISTINCT FROM n.code THEN '药监 XML 及医保来源未披露同一 27 位码'
            WHEN NULLIF(n.business->>'company', '') IS DISTINCT FROM u.business->>'registrant'
              OR NOT COALESCE((u.business->'registrations') ? NULLIF(n.business->>'registration', ''), false)
              OR NULLIF(n.business->>'model_specification', '') IS NULL
              OR NULLIF(n.business->>'model_specification', '') IS DISTINCT FROM u.business->>'model_specification'
              THEN '缺少同注册人、同证号及完整同品规的原始证据'
            WHEN n.business->>'package_scope' IS DISTINCT FROM '最小销售单元'
              OR n.business->>'package_quantity' IS NULL
              OR n.business->>'package_quantity' IS DISTINCT FROM u.business->>'package_quantity'
              THEN '缺少一致的最小销售单元包装及数量证据'
            WHEN EXISTS (
              SELECT FROM orth_governance.identifier_stream_record other
              JOIN orth_governance.identifier_stream_batch approved USING (batch_id)
              WHERE (other.code = n.code OR other.di = n.di) AND approved.kind = 'observation' AND approved.reviewed_at IS NOT NULL
                AND other.issue IS NULL AND
                (other.di <> n.di OR other.code <> n.code
                 OR (NULLIF(other.business->>'company', '') IS NOT NULL AND other.business->>'company' <> n.business->>'company')
                 OR (NULLIF(other.business->>'registration', '') IS NOT NULL
                     AND NOT (u.business->'registrations') ? (other.business->>'registration'))
                 OR (NULLIF(other.business->>'model_specification', '') IS NOT NULL
                     AND other.business->>'model_specification' <> n.business->>'model_specification')
                 OR (NULLIF(other.business->>'package_scope', '') IS NOT NULL
                     AND other.business->>'package_scope' <> n.business->>'package_scope')
                 OR (other.business->>'package_quantity' IS NOT NULL
                     AND other.business->>'package_quantity' <> n.business->>'package_quantity'))
            ) THEN '已确认的其他来源存在品规、DI 或包装差异'
       END AS review_reason,
       b.reviewed_at
FROM orth_governance.identifier_stream_record n
JOIN orth_governance.identifier_stream_batch b USING (batch_id)
LEFT JOIN LATERAL (
    SELECT * FROM orth_catalog.udi_stream_current WHERE di = n.di ORDER BY device_key LIMIT 1
) u ON true
WHERE b.kind = 'observation';

CREATE VIEW orth_catalog.identifier_stream_link_v1 AS
SELECT m.system_id, m.di, m.code, n.business, m.reviewed_at,
       m.batch_id, m.ordinal, m.udi_batch_id, m.udi_ordinal
FROM orth_governance.identifier_stream_match_v1 m
JOIN orth_catalog.nhsa_observation_v1 n USING (batch_id, ordinal)
WHERE m.reviewed_at IS NOT NULL AND m.review_reason IS NULL;

CREATE VIEW orth_governance.identifier_stream_udi_review_v1 AS
SELECT u.batch_id, u.ordinal, '药监 XML 列有医保码，仍需同品规与包装的独立来源'::text AS reason
FROM orth_catalog.udi_stream_current u
WHERE u.code IS NOT NULL AND NOT EXISTS (
    SELECT FROM orth_catalog.identifier_stream_link_v1 link
    WHERE link.di = u.di AND link.system_id = u.system_id AND link.code = u.code
);

CREATE FUNCTION orth_catalog.review_identifier_stream(target text, operator_name text, note text)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    candidate orth_governance.identifier_stream_batch%ROWTYPE;
BEGIN
    IF NULLIF(btrim(operator_name), '') IS NULL OR NULLIF(btrim(note), '') IS NULL
       OR length(operator_name) > 200 OR length(note) > 500 THEN
        RAISE EXCEPTION '须记录复核人和依据';
    END IF;
    -- Serialize publications so a concurrent shard cannot miss a newer revision or equal-rank conflict.
    PERFORM pg_advisory_xact_lock(hashtextextended('orth_catalog.review_identifier_stream', 0));
    SELECT * INTO candidate FROM orth_governance.identifier_stream_batch WHERE batch_id = target;
    IF NOT FOUND OR NOT candidate.complete THEN RETURN false; END IF;
    IF candidate.reviewed_at IS NOT NULL THEN RETURN true; END IF;
    IF NOT EXISTS (
        SELECT FROM orth_governance.stream_intake_status s WHERE s.id = target AND s.state = 'complete'
          AND s.source->>'checksum' <> 'mismatch' AND s.missing_tail = 0 AND s.conflict = 0
    ) THEN RETURN false; END IF;
    UPDATE orth_governance.identifier_stream_batch
        SET reviewer = operator_name, review_note = note, reviewed_at = clock_timestamp()
        WHERE batch_id = target;
    IF candidate.kind NOT IN ('full', 'incremental') THEN RETURN true; END IF;

    WITH touched AS MATERIALIZED (
        SELECT DISTINCT device_key FROM orth_governance.identifier_stream_record
        WHERE batch_id = target AND device_key IS NOT NULL AND version_order IS NOT NULL AND issue IS NULL
    ), selected AS MATERIALIZED (
        SELECT best.*
        FROM touched
        CROSS JOIN LATERAL (
            SELECT r.*, b.kind
            FROM orth_governance.identifier_stream_record r
            JOIN orth_governance.identifier_stream_batch b USING (batch_id)
            WHERE r.device_key = touched.device_key AND r.version_order IS NOT NULL AND r.issue IS NULL AND b.reviewed_at IS NOT NULL
            ORDER BY r.version_order DESC, r.correction_order DESC, (b.kind = 'full') DESC, r.batch_id, r.ordinal
            LIMIT 1
        ) best
        WHERE NOT EXISTS (
            SELECT FROM orth_governance.identifier_stream_record r
            JOIN orth_governance.identifier_stream_batch b USING (batch_id)
            WHERE r.device_key = best.device_key AND r.version_order = best.version_order
              AND r.correction_order = best.correction_order AND r.issue IS NULL AND b.reviewed_at IS NOT NULL
              AND ((r.business - 'source', r.code) IS DISTINCT FROM (best.business - 'source', best.code))
        )
    ), withdrawn AS (
        DELETE FROM orth_catalog.udi_stream_current u
        USING touched WHERE u.device_key = touched.device_key
          AND NOT EXISTS (SELECT FROM selected WHERE device_key = touched.device_key)
    )
    INSERT INTO orth_catalog.udi_stream_current (device_key, system_id, di, package_dis, code, business, batch_id, ordinal)
    SELECT device_key, 'udi_' || md5(jsonb_build_array('nmpa-device-key', device_key)::text), di,
           ARRAY(SELECT pack->>'di' FROM jsonb_array_elements(business->'packages') pack), code, business, batch_id, ordinal
    FROM selected
    ON CONFLICT (device_key) DO UPDATE SET (di, package_dis, code, business, batch_id, ordinal) =
        (EXCLUDED.di, EXCLUDED.package_dis, EXCLUDED.code, EXCLUDED.business, EXCLUDED.batch_id, EXCLUDED.ordinal)
    WHERE (udi_stream_current.batch_id, udi_stream_current.ordinal) IS DISTINCT FROM (EXCLUDED.batch_id, EXCLUDED.ordinal);
    RETURN true;
END;
$$;

CREATE VIEW orth_governance.identifier_stream_conflicts_v1 AS
SELECT r.batch_id, r.ordinal, conflict.batch_id AS prior_batch_id, conflict.ordinal AS prior_ordinal,
       '同设备键、版本和纠错序号的官方记录不一致'::text AS reason
FROM orth_governance.identifier_stream_record r
JOIN LATERAL (
  SELECT peer.batch_id, peer.ordinal FROM orth_governance.identifier_stream_record peer
  WHERE peer.device_key = r.device_key AND peer.version_order = r.version_order
    AND peer.correction_order = r.correction_order AND peer.issue IS NULL
    AND ((peer.business - 'source', peer.code) IS DISTINCT FROM (r.business - 'source', r.code))
  ORDER BY peer.batch_id, peer.ordinal LIMIT 1
) conflict ON r.issue IS NULL AND r.version_order IS NOT NULL;

REVOKE ALL ON FUNCTION orth_catalog.review_identifier_stream(text,text,text) FROM PUBLIC;
REVOKE ALL ON orth_governance.identifier_stream_batch, orth_governance.identifier_stream_record,
    orth_governance.identifier_stream_match_v1, orth_governance.identifier_stream_conflicts_v1,
    orth_governance.identifier_stream_udi_review_v1, orth_catalog.udi_stream_current,
    orth_catalog.udi_stream_v1, orth_catalog.nhsa_observation_v1, orth_catalog.udi_nhsa_observation_v1,
    orth_catalog.identifier_stream_link_v1 FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orth_catalog.review_identifier_stream(text,text,text) TO orth_publisher;
GRANT SELECT, INSERT ON orth_governance.identifier_stream_batch, orth_governance.identifier_stream_record TO orth_worker;
GRANT UPDATE (next_ordinal, complete) ON orth_governance.identifier_stream_batch TO orth_worker;
GRANT SELECT ON orth_governance.identifier_stream_batch, orth_governance.identifier_stream_record,
    orth_governance.identifier_stream_match_v1, orth_governance.identifier_stream_conflicts_v1,
    orth_governance.identifier_stream_udi_review_v1 TO orth_governance;
GRANT SELECT ON orth_catalog.udi_stream_v1, orth_catalog.nhsa_observation_v1,
    orth_catalog.udi_nhsa_observation_v1, orth_catalog.identifier_stream_link_v1 TO orth_application;
