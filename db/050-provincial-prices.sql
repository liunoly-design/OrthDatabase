CREATE TABLE orth_governance.provincial_price_batch (
    batch_id text PRIMARY KEY REFERENCES orth_governance.stream_intake_batch(id),
    scope jsonb NOT NULL
);

CREATE TABLE orth_governance.provincial_price_row (
    batch_id text NOT NULL REFERENCES orth_governance.provincial_price_batch(batch_id),
    ordinal integer NOT NULL,
    price_id text,
    subject_key text,
    label text,
    amount_field text NOT NULL,
    amount_raw text,
    amount numeric CHECK (amount > 0),
    unit text,
    issue text,
    PRIMARY KEY (batch_id, ordinal),
    FOREIGN KEY (batch_id, ordinal) REFERENCES orth_governance.stream_intake_row(batch_id, ordinal)
);

CREATE INDEX provincial_price_row_identity ON orth_governance.provincial_price_row(price_id)
    WHERE price_id IS NOT NULL;
CREATE INDEX provincial_price_row_review ON orth_governance.provincial_price_row(batch_id, issue, ordinal);
CREATE INDEX provincial_price_batch_filters ON orth_governance.provincial_price_batch
    ((scope->>'region'), (scope->>'kind'), (scope->>'effect'), batch_id);

CREATE VIEW orth_governance.provincial_price_review AS
SELECT r.*, b.scope, s.source, s.parser_version, raw.position, raw.fields, raw.disposition, raw.reason
FROM orth_governance.provincial_price_row r
JOIN orth_governance.provincial_price_batch b USING (batch_id)
JOIN orth_governance.stream_intake_status s ON s.id = r.batch_id
JOIN orth_governance.stream_intake_row raw USING (batch_id, ordinal);

CREATE TABLE orth_governance.provincial_price_publication (
    price_id text PRIMARY KEY,
    batch_id text NOT NULL,
    ordinal integer NOT NULL,
    reviewed_by text NOT NULL,
    reviewed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (batch_id, ordinal) REFERENCES orth_governance.provincial_price_row(batch_id, ordinal)
);

CREATE TABLE orth_governance.provincial_price_evidence (
    price_id text NOT NULL REFERENCES orth_governance.provincial_price_publication(price_id),
    batch_id text NOT NULL,
    ordinal integer NOT NULL,
    reviewed_by text NOT NULL,
    reviewed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (price_id, batch_id, ordinal),
    FOREIGN KEY (batch_id, ordinal) REFERENCES orth_governance.provincial_price_row(batch_id, ordinal)
);

CREATE VIEW orth_catalog.provincial_price_v1 AS
SELECT p.price_id, r.subject_key, r.label, r.amount, r.amount_raw, r.amount_field, r.unit,
    r.scope->>'region' AS region, r.scope->>'series' AS series, r.scope->>'kind' AS price_type,
    r.scope->>'effect' AS effect, r.scope->>'currency' AS currency, r.scope->>'serviceFee' AS service_fee,
    r.scope->>'effectiveFrom' AS effective_from, r.scope->>'effectiveThrough' AS effective_through,
    r.scope->>'observedOn' AS observed_on,
    r.source->>'version' AS source_version, p.reviewed_at AS published_at
FROM orth_governance.provincial_price_publication p
JOIN orth_governance.provincial_price_review r USING (batch_id, ordinal);

CREATE VIEW orth_catalog.provincial_price_evidence_v1 AS
SELECT e.price_id, r.position, r.amount_field, r.amount_raw, r.parser_version,
    r.source->>'publisher' AS publisher, r.source->>'url' AS source_url, r.source->>'notice' AS notice_url,
    r.source->>'sha256' AS source_sha256, r.source->>'version' AS source_version,
    r.scope->>'basis' AS basis, e.reviewed_at
FROM orth_governance.provincial_price_evidence e
JOIN orth_governance.provincial_price_review r USING (batch_id, ordinal);

CREATE FUNCTION orth_catalog.publish_provincial_price(p_batch text, p_ordinal integer, p_actor text)
RETURNS TABLE (outcome text, price_id text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    candidate orth_governance.provincial_price_review%ROWTYPE;
BEGIN
    SELECT * INTO candidate FROM orth_governance.provincial_price_review
    WHERE batch_id = p_batch AND ordinal = p_ordinal;
    IF NOT FOUND THEN
        RETURN QUERY SELECT 'not_found'::text, NULL::text;
        RETURN;
    END IF;
    IF candidate.issue IS NOT NULL OR candidate.disposition NOT IN ('imported', 'duplicate')
        OR candidate.price_id IS NULL OR candidate.amount IS NULL
        OR candidate.scope->>'effect' NOT IN ('effective', 'observed')
        OR (candidate.scope->>'effect' = 'effective' AND
            (candidate.source->>'notice' IS NULL OR candidate.scope->>'basis' IS NULL OR candidate.scope->>'effectiveFrom' IS NULL))
        OR (candidate.scope->>'effect' = 'observed' AND candidate.scope->>'kind' NOT IN ('listing', 'reference')) THEN
        RETURN QUERY SELECT 'ineligible'::text, NULL::text;
        RETURN;
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('provincial-release:' || jsonb_build_array(
        candidate.scope->>'region', candidate.scope->>'series', candidate.scope->>'kind',
        candidate.source->>'version')::text, 0));
    IF EXISTS (
        SELECT 1 FROM orth_governance.provincial_price_review other
        WHERE other.price_id = candidate.price_id AND (
            other.disposition = 'conflict' OR
            (other.disposition IN ('imported', 'duplicate') AND (
                other.amount IS DISTINCT FROM candidate.amount OR other.unit IS DISTINCT FROM candidate.unit OR
                other.label IS DISTINCT FROM candidate.label OR
                (other.scope - ARRAY['basis', 'amountFields', 'labelFields', 'unitField']) IS DISTINCT FROM
                (candidate.scope - ARRAY['basis', 'amountFields', 'labelFields', 'unitField'])
            ))
        )
    ) THEN
        RETURN QUERY SELECT 'conflict'::text, candidate.price_id;
        RETURN;
    END IF;

    INSERT INTO orth_governance.provincial_price_publication VALUES
        (candidate.price_id, p_batch, p_ordinal, p_actor) ON CONFLICT ON CONSTRAINT provincial_price_publication_pkey DO NOTHING;
    INSERT INTO orth_governance.provincial_price_evidence (price_id, batch_id, ordinal, reviewed_by)
        VALUES (candidate.price_id, p_batch, p_ordinal, p_actor) ON CONFLICT ON CONSTRAINT provincial_price_evidence_pkey DO NOTHING;
    RETURN QUERY SELECT 'published'::text, candidate.price_id;
END $$;

REVOKE ALL ON FUNCTION orth_catalog.publish_provincial_price(text, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orth_catalog.publish_provincial_price(text, integer, text) TO orth_publisher;
GRANT SELECT, INSERT ON orth_governance.provincial_price_batch, orth_governance.provincial_price_row TO orth_worker;
GRANT SELECT ON orth_governance.provincial_price_batch, orth_governance.provincial_price_row,
    orth_governance.provincial_price_review, orth_governance.provincial_price_evidence TO orth_governance;
GRANT SELECT ON orth_catalog.provincial_price_v1, orth_catalog.provincial_price_evidence_v1 TO orth_application;

REVOKE ALL ON orth_governance.provincial_price_batch, orth_governance.provincial_price_row,
    orth_governance.provincial_price_review, orth_governance.provincial_price_publication,
    orth_governance.provincial_price_evidence, orth_catalog.provincial_price_v1,
    orth_catalog.provincial_price_evidence_v1 FROM PUBLIC;
