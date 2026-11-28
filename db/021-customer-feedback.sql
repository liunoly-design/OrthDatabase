CREATE TABLE orth_app.customer_feedback (
    id uuid PRIMARY KEY,
    kind text NOT NULL CHECK (kind IN ('missing', 'correction', 'suggestion')),
    context jsonb NOT NULL CHECK (jsonb_typeof(context) = 'object' AND octet_length(context::text) <= 16384),
    message text NOT NULL CHECK (char_length(message) BETWEEN 1 AND 1000),
    evidence text CHECK (char_length(evidence) BETWEEN 1 AND 500),
    submitted_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX customer_feedback_queue ON orth_app.customer_feedback (submitted_at DESC, id DESC);

CREATE TABLE orth_app.feedback_rate_secret (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    secret uuid NOT NULL DEFAULT gen_random_uuid()
);
INSERT INTO orth_app.feedback_rate_secret DEFAULT VALUES;

CREATE TABLE orth_app.feedback_rate (
    window_hour bigint NOT NULL,
    scope bytea NOT NULL,
    accepted integer NOT NULL,
    PRIMARY KEY (window_hour, scope)
);

CREATE FUNCTION orth_app.receive_feedback(
    receipt uuid, feedback_kind text, feedback_context jsonb, feedback_message text,
    feedback_evidence text, client_address inet
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    existing orth_app.customer_feedback%ROWTYPE;
    scope_key bytea;
    -- Empty bytea is the shared quota. Client keys are always 32 bytes.
    global_key CONSTANT bytea := ''::bytea;
    current_hour bigint;
BEGIN
    -- Serialize the short intake write so idempotency and both quotas are atomic.
    PERFORM pg_advisory_xact_lock(hashtextextended('orth_app.receive_feedback', 0));
    SELECT * INTO existing FROM orth_app.customer_feedback WHERE id = receipt;
    IF FOUND THEN
        IF (existing.kind, existing.context, existing.message, existing.evidence)
            IS NOT DISTINCT FROM (feedback_kind, feedback_context, feedback_message, feedback_evidence)
        THEN RETURN 'duplicate';
        END IF;
        RETURN 'conflict';
    END IF;

    current_hour := floor(extract(epoch FROM clock_timestamp()) / 3600);
    SELECT sha256(convert_to(secret::text || ':' ||
        CASE
            WHEN client_address <<= inet '::ffff:0:0/96' THEN
                host(inet '0.0.0.0' + (client_address - inet '::ffff:0:0'))
            WHEN family(client_address) = 6 THEN network(set_masklen(client_address, 64))::text
            ELSE host(client_address)
        END, 'UTF8'))
    INTO scope_key FROM orth_app.feedback_rate_secret WHERE singleton;
    DELETE FROM orth_app.feedback_rate WHERE window_hour < current_hour;

    IF EXISTS (
        SELECT 1 FROM orth_app.feedback_rate
        WHERE window_hour = current_hour AND
            (scope = scope_key AND accepted >= 6 OR scope = global_key AND accepted >= 1200)
    ) THEN RETURN 'rate_limited';
    END IF;

    IF (feedback_context->>'page' = 'catalog-price' AND NOT EXISTS (
        SELECT 1 FROM orth_catalog.catalog_price_v1 WHERE price_id = feedback_context->>'price_id'
    )) OR (feedback_context->>'page' = 'price' AND NOT EXISTS (
        SELECT 1 FROM orth_catalog.price_v1 WHERE price_id = feedback_context->>'price_id'
    )) THEN RETURN 'price_not_found';
    END IF;

    INSERT INTO orth_app.customer_feedback (id, kind, context, message, evidence)
    VALUES (receipt, feedback_kind, feedback_context, feedback_message, feedback_evidence);
    INSERT INTO orth_app.feedback_rate (window_hour, scope, accepted)
    VALUES (current_hour, scope_key, 1), (current_hour, global_key, 1)
    ON CONFLICT (window_hour, scope) DO UPDATE SET accepted = feedback_rate.accepted + 1;
    RETURN 'created';
END;
$$;

REVOKE ALL ON FUNCTION orth_app.receive_feedback(uuid, text, jsonb, text, text, inet) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orth_app.receive_feedback(uuid, text, jsonb, text, text, inet) TO orth_application;

-- The shared database is the delivery boundary. Operators receive the submitted snapshot,
-- without access to intake quotas or identity metadata through this projection.
CREATE VIEW orth_governance.customer_feedback_v1 AS
SELECT id, kind, context, message, evidence, submitted_at
FROM orth_app.customer_feedback;

CREATE TABLE orth_governance.customer_feedback_audit (
    feedback_id uuid NOT NULL REFERENCES orth_app.customer_feedback (id),
    revision integer NOT NULL CHECK (revision > 0),
    status text NOT NULL CHECK (status IN ('open', 'reviewing', 'resolved')),
    note text NOT NULL CHECK (char_length(note) BETWEEN 1 AND 500),
    operator text NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (feedback_id, revision)
);

GRANT SELECT ON orth_governance.customer_feedback_v1 TO orth_governance;
GRANT SELECT ON orth_governance.customer_feedback_audit TO orth_governance;

CREATE FUNCTION orth_governance.record_feedback_status(
    receipt uuid, expected_revision integer, next_status text, handling_note text, handled_by text
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    latest orth_governance.customer_feedback_audit%ROWTYPE;
    current_revision integer;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended(receipt::text, 11));
    IF NOT EXISTS (SELECT 1 FROM orth_governance.customer_feedback_v1 WHERE id = receipt) THEN
        RETURN 'missing';
    END IF;
    SELECT * INTO latest FROM orth_governance.customer_feedback_audit
    WHERE feedback_id = receipt ORDER BY revision DESC LIMIT 1;
    current_revision := coalesce(latest.revision, 0);
    IF current_revision = expected_revision + 1
        AND (latest.status, latest.note, latest.operator) = (next_status, handling_note, handled_by) THEN
        RETURN 'duplicate';
    END IF;
    IF current_revision <> expected_revision OR coalesce(latest.status, 'open') = next_status THEN
        RETURN 'conflict';
    END IF;
    INSERT INTO orth_governance.customer_feedback_audit (feedback_id, revision, status, note, operator)
    VALUES (receipt, current_revision + 1, next_status, handling_note, handled_by);
    RETURN 'recorded';
END;
$$;
REVOKE ALL ON FUNCTION orth_governance.record_feedback_status(uuid, integer, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orth_governance.record_feedback_status(uuid, integer, text, text, text) TO orth_governance;
