CREATE TABLE IF NOT EXISTS orth_governance.catalog_replay (
    replay_id text PRIMARY KEY CHECK (replay_id ~ '^[0-9a-f]{64}$'),
    parser_version text NOT NULL,
    evidence_version text NOT NULL CHECK (evidence_version ~ '^[0-9a-f]{64}$'),
    scope jsonb NOT NULL,
    supply_source jsonb NOT NULL CHECK (replay_id = supply_source->>'sha256'),
    award_source jsonb NOT NULL,
    imported_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS orth_governance.catalog_replay_attempt (
    attempt_id uuid PRIMARY KEY,
    parser_version text NOT NULL,
    expected_sha256 text NOT NULL CHECK (expected_sha256 ~ '^[0-9a-f]{64}$'),
    replay_id text REFERENCES orth_governance.catalog_replay,
    phase text NOT NULL DEFAULT 'verifying' CHECK (phase IN ('verifying', 'reading', 'staging', 'imported', 'failed')),
    processed_rows integer NOT NULL DEFAULT 0 CHECK (processed_rows >= 0),
    started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    finished_at timestamptz,
    error text,
    CHECK ((phase IN ('imported', 'failed')) = (finished_at IS NOT NULL)),
    CHECK ((phase = 'failed') = (error IS NOT NULL)),
    CHECK ((phase = 'imported') = (replay_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS catalog_replay_attempt_recent ON orth_governance.catalog_replay_attempt (started_at DESC, attempt_id);

CREATE TABLE IF NOT EXISTS orth_governance.catalog_replay_row (
    replay_id text NOT NULL REFERENCES orth_governance.catalog_replay,
    sheet_name text NOT NULL CHECK (sheet_name IN ('系统表', '产品表', '规格型号表', '附件中选结果表')),
    row_number integer NOT NULL CHECK (row_number > 1),
    kind text NOT NULL CHECK (kind IN ('system', 'component', 'product_spec', 'price')),
    value text,
    original_cells jsonb NOT NULL,
    disposition text NOT NULL CHECK (disposition IN ('pending_review', 'duplicate', 'unmatched', 'conflict', 'invalid')),
    reason text,
    matched_system_codes text[],
    component_price_id text,
    PRIMARY KEY (replay_id, sheet_name, row_number),
    CHECK (disposition = 'pending_review' OR reason IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS catalog_replay_row_disposition
    ON orth_governance.catalog_replay_row (replay_id, sheet_name, disposition, row_number);
CREATE INDEX IF NOT EXISTS catalog_replay_row_identifier
    ON orth_governance.catalog_replay_row (replay_id, sheet_name, value, row_number);

CREATE TABLE IF NOT EXISTS orth_governance.catalog_candidate (
    replay_id text NOT NULL REFERENCES orth_governance.catalog_replay,
    kind text NOT NULL CHECK (kind IN ('system', 'component', 'product_spec', 'price')),
    value text NOT NULL,
    snapshot jsonb NOT NULL,
    dependencies jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(dependencies) = 'array'),
    PRIMARY KEY (replay_id, kind, value),
    CHECK (value IS NOT DISTINCT FROM CASE WHEN kind = 'price' THEN snapshot->>'price_id' ELSE snapshot#>>'{key,value}' END)
);

CREATE TABLE IF NOT EXISTS orth_governance.catalog_review (
    review_id text PRIMARY KEY CHECK (review_id ~ '^[0-9a-f]{64}$'),
    replay_id text NOT NULL REFERENCES orth_governance.catalog_replay,
    items jsonb NOT NULL CHECK (jsonb_typeof(items) = 'array' AND jsonb_array_length(items) > 0),
    submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    submitted_by text NOT NULL,
    reviewed_at timestamptz,
    reviewed_by text,
    published_at timestamptz,
    published_by text,
    CHECK ((reviewed_at IS NULL) = (reviewed_by IS NULL)),
    CHECK ((published_at IS NULL) = (published_by IS NULL)),
    CHECK (published_at IS NULL OR reviewed_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS catalog_review_by_replay ON orth_governance.catalog_review (replay_id, submitted_at, review_id);

CREATE TABLE IF NOT EXISTS orth_catalog.catalog_fact (
    kind text NOT NULL CHECK (kind IN ('system', 'component', 'product_spec')),
    namespace text NOT NULL,
    value text NOT NULL,
    snapshot jsonb NOT NULL,
    review_id text NOT NULL REFERENCES orth_governance.catalog_review,
    PRIMARY KEY (kind, namespace, value),
    CHECK ((namespace, value) = (snapshot#>>'{key,namespace}', snapshot#>>'{key,value}'))
);
CREATE INDEX IF NOT EXISTS catalog_fact_component
    ON orth_catalog.catalog_fact ((snapshot#>>'{component,namespace}'), (snapshot#>>'{component,value}'), value)
    WHERE kind = 'product_spec';

CREATE OR REPLACE VIEW orth_catalog.catalog_system_v1 AS
SELECT namespace, value, snapshot FROM orth_catalog.catalog_fact WHERE kind = 'system';

CREATE OR REPLACE VIEW orth_catalog.catalog_system_price_v1 AS
SELECT link->>'price_id' AS price_id, namespace, value, link->'evidence' AS evidence
FROM orth_catalog.catalog_system_v1
CROSS JOIN LATERAL jsonb_array_elements(snapshot->'price_links') AS links(link);

CREATE OR REPLACE VIEW orth_catalog.catalog_component_v1 AS
SELECT namespace, value, jsonb_set(fact.snapshot, '{price_ids}', coalesce((
    SELECT jsonb_agg(price.price_id ORDER BY price.price_id)
    FROM orth_catalog.component_price AS price
    WHERE (price.snapshot#>>'{component,namespace}', price.snapshot#>>'{component,value}') =
          (fact.namespace, fact.value)
), '[]'::jsonb)) AS snapshot
FROM orth_catalog.catalog_fact AS fact WHERE kind = 'component';

CREATE OR REPLACE VIEW orth_catalog.catalog_specification_v1 AS
SELECT namespace, value, snapshot FROM orth_catalog.catalog_fact WHERE kind = 'product_spec';

CREATE OR REPLACE VIEW orth_catalog.catalog_price_v1 AS
SELECT price_id, to_jsonb(price) - 'published_at' AS snapshot FROM orth_catalog.price_v1 AS price
UNION ALL
SELECT price_id, snapshot || '{"contract_version":1,"subject_kind":"component","currency":"CNY"}'::jsonb
    FROM orth_catalog.component_price_v1
UNION ALL
SELECT price_id, snapshot || jsonb_build_object('contract_version', 1, 'subject_kind', 'product_spec',
          'currency', 'CNY', 'product_spec_id', spec_id)
    FROM orth_catalog.specification_price_v1;

CREATE OR REPLACE FUNCTION orth_governance.review_catalog(target_review text, operator_name text)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
    UPDATE orth_governance.catalog_review
    SET reviewed_at = clock_timestamp(), reviewed_by = operator_name
    WHERE review_id = target_review AND reviewed_at IS NULL
$$;

CREATE OR REPLACE FUNCTION orth_catalog.publish_catalog_review(target_review text, operator_name text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    packet orth_governance.catalog_review%ROWTYPE;
    fact orth_governance.catalog_candidate%ROWTYPE;
    fact_namespace text;
    price_proposal jsonb;
    price_candidate_id text;
BEGIN
    SELECT * INTO packet FROM orth_governance.catalog_review WHERE review_id = target_review FOR UPDATE;
    IF NOT FOUND OR packet.reviewed_at IS NULL THEN
        RETURN false;
    END IF;
    IF packet.published_at IS NOT NULL THEN
        RETURN true;
    END IF;

    IF EXISTS (
        SELECT 1
        FROM jsonb_to_recordset(packet.items) AS item(kind text, value text)
        LEFT JOIN orth_governance.catalog_candidate AS candidate
          ON (candidate.replay_id, candidate.kind, candidate.value) = (packet.replay_id, item.kind, item.value)
        WHERE candidate.value IS NULL OR NOT packet.items @> candidate.dependencies
    ) THEN
        RETURN false;
    END IF;

    FOR fact IN
        SELECT candidate.* FROM jsonb_to_recordset(packet.items) AS item(kind text, value text)
        JOIN orth_governance.catalog_candidate AS candidate
          ON (candidate.replay_id, candidate.kind, candidate.value) = (packet.replay_id, item.kind, item.value)
        ORDER BY candidate.kind COLLATE "C", candidate.value COLLATE "C"
    LOOP
        IF fact.kind = 'price' AND fact.snapshot->>'subject_kind' = 'kit_category' THEN
            UPDATE orth_governance.import_candidate
            SET reviewed_at = packet.reviewed_at, reviewed_by = packet.reviewed_by
            WHERE price_id = fact.value AND reviewed_at IS NULL;
            IF NOT orth_catalog.publish_price(fact.value, operator_name) THEN
                RAISE SQLSTATE 'OD023';
            END IF;
        ELSIF fact.kind = 'price' AND fact.snapshot->>'subject_kind' = 'component' THEN
            price_proposal := jsonb_build_object('kind', 'component_price', 'price',
                fact.snapshot - ARRAY['contract_version', 'subject_kind', 'currency']);
            price_candidate_id := encode(sha256(convert_to(price_proposal::text, 'UTF8')), 'hex');
            INSERT INTO orth_governance.specification_candidate
                (candidate_id, proposal, submitted_by, reviewed_at, reviewed_by)
            VALUES (price_candidate_id, price_proposal, packet.submitted_by, packet.reviewed_at, packet.reviewed_by)
            ON CONFLICT (candidate_id) DO UPDATE
            SET reviewed_at = coalesce(specification_candidate.reviewed_at, EXCLUDED.reviewed_at),
                reviewed_by = coalesce(specification_candidate.reviewed_by, EXCLUDED.reviewed_by)
            WHERE specification_candidate.proposal = EXCLUDED.proposal;
            IF NOT FOUND OR NOT orth_catalog.publish_specification(price_candidate_id, operator_name) THEN
                RAISE SQLSTATE 'OD023';
            END IF;
        ELSIF fact.kind = 'price' THEN
            RAISE SQLSTATE 'OD023';
        ELSE
            fact_namespace := fact.snapshot#>>'{key,namespace}';
            INSERT INTO orth_catalog.catalog_fact AS published (kind, namespace, value, snapshot, review_id)
            VALUES (fact.kind, fact_namespace, fact.value, fact.snapshot, packet.review_id)
            ON CONFLICT (kind, namespace, value) DO NOTHING;
            IF NOT EXISTS (SELECT 1 FROM orth_catalog.catalog_fact AS published
                WHERE (published.kind, published.namespace, published.value, published.snapshot) =
                      (fact.kind, fact_namespace, fact.value, fact.snapshot)) THEN
                RAISE SQLSTATE 'OD023';
            END IF;
        END IF;
    END LOOP;

    UPDATE orth_governance.catalog_review
    SET published_at = clock_timestamp(), published_by = operator_name
    WHERE review_id = target_review;
    RETURN true;
EXCEPTION WHEN SQLSTATE 'OD023' THEN
    RETURN false;
END;
$$;

REVOKE ALL ON TABLE orth_governance.catalog_replay, orth_governance.catalog_replay_attempt, orth_governance.catalog_replay_row,
    orth_governance.catalog_candidate, orth_governance.catalog_review, orth_catalog.catalog_fact,
    orth_catalog.catalog_system_v1, orth_catalog.catalog_system_price_v1, orth_catalog.catalog_component_v1,
    orth_catalog.catalog_specification_v1, orth_catalog.catalog_price_v1 FROM PUBLIC;
REVOKE ALL ON FUNCTION orth_governance.review_catalog(text, text), orth_catalog.publish_catalog_review(text, text) FROM PUBLIC;
GRANT SELECT ON orth_governance.catalog_replay, orth_governance.catalog_replay_attempt,
    orth_governance.catalog_replay_row, orth_governance.catalog_candidate,
    orth_governance.catalog_review TO orth_governance;
GRANT SELECT ON orth_governance.catalog_replay TO orth_worker;
GRANT INSERT (attempt_id, parser_version, expected_sha256), UPDATE (replay_id, phase, processed_rows, finished_at, error)
    ON orth_governance.catalog_replay_attempt TO orth_worker;
GRANT SELECT (attempt_id) ON orth_governance.catalog_replay_attempt TO orth_worker;
GRANT INSERT ON orth_governance.catalog_replay, orth_governance.catalog_replay_row, orth_governance.catalog_candidate TO orth_worker;
GRANT INSERT (review_id, replay_id, items, submitted_by) ON orth_governance.catalog_review TO orth_governance;
GRANT EXECUTE ON FUNCTION orth_governance.review_catalog(text, text) TO orth_governance;
GRANT SELECT ON orth_catalog.component_price_v1 TO orth_governance;
GRANT EXECUTE ON FUNCTION orth_catalog.publish_catalog_review(text, text) TO orth_publisher;
GRANT SELECT ON orth_catalog.catalog_system_v1, orth_catalog.catalog_system_price_v1, orth_catalog.catalog_component_v1,
    orth_catalog.catalog_specification_v1, orth_catalog.catalog_price_v1 TO orth_application;
