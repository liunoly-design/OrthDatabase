-- Keep the approved correction flag readable without granting revision evidence.
CREATE OR REPLACE VIEW orth_catalog.official_price_correction_v1 AS
SELECT revision.price_id
FROM orth_catalog.publication_revision AS revision
JOIN orth_catalog.price_record AS current USING (price_id)
WHERE revision.operation = 'official_correction' AND revision.source = current.source;

REVOKE ALL ON orth_catalog.official_price_correction_v1 FROM PUBLIC;
GRANT SELECT ON orth_catalog.official_price_correction_v1 TO orth_application;
REVOKE SELECT ON orth_catalog.price_evidence_v1 FROM orth_application;
GRANT SELECT ON orth_catalog.price_evidence_v1, orth_catalog.specification_price_v1 TO orth_governance;

CREATE INDEX IF NOT EXISTS price_scope_category ON orth_catalog.price_record (product_system, applicant);

CREATE OR REPLACE VIEW orth_catalog.price_v1 AS
SELECT 1 AS contract_version, price_id, record_version, 'published'::text AS record_status,
       supersedes_price_id, coalesce(source#>>'{procurement_scope,round_id}', 'GH-HD2024-1') AS round_id,
       amount::text AS amount, 'CNY'::text AS currency, '元/套'::text AS unit,
       '正式中选价'::text AS price_type, 'kit_category'::text AS subject_kind,
       product_system, applicant, NULL::text AS product_spec_id, NULL::text AS kit_version_id,
       NULL::integer AS pack_quantity, region, NULL::text AS hospital_id,
       to_char(effective_from, 'YYYY-MM-DD') AS effective_from, NULL::text AS effective_to,
       service_fee_basis, source,
       to_char(published_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS published_at
FROM orth_catalog.price_record;


-- Retain the original unpublished/reviewed/published transaction and lock on
-- the same normalized scope used by the collector.
CREATE OR REPLACE FUNCTION orth_governance.price_scope_identity(provenance jsonb, include_announced boolean)
RETURNS jsonb
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
    SELECT jsonb_build_array(provenance#>>'{procurement_scope,tier}',
        provenance#>>'{procurement_scope,round_id}', provenance#>>'{procurement_scope,coverage}',
        provenance#>>'{procurement_scope,alliance_name}',
        CASE WHEN include_announced THEN provenance#>>'{procurement_scope,announced_on}' END)
$$;
REVOKE ALL ON FUNCTION orth_governance.price_scope_identity(jsonb, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orth_governance.price_scope_identity(jsonb, boolean) TO orth_governance, orth_worker;

CREATE OR REPLACE FUNCTION orth_catalog.publish_price(candidate_id text, operator_name text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    proposal orth_governance.import_candidate%ROWTYPE;
    target orth_catalog.price_record%ROWTYPE;
    action text;
    published_id text;
    target_governance jsonb;
    revision_at timestamptz;
BEGIN
    SELECT * INTO proposal FROM orth_governance.import_candidate WHERE price_id = candidate_id FOR UPDATE;
    IF NOT FOUND OR proposal.reviewed_at IS NULL THEN
        RETURN false;
    END IF;
    IF EXISTS (SELECT 1 FROM orth_catalog.publication_revision AS r WHERE r.candidate_id = proposal.price_id) THEN
        RETURN true;
    END IF;

    action := coalesce(proposal.change_request->>'operation', 'initial');
    published_id := coalesce(proposal.source_price_id, proposal.price_id);

    IF action IN ('initial', 'official_correction') THEN
        PERFORM pg_advisory_xact_lock(hashtextextended(published_id, 3));
        IF EXISTS (SELECT 1 FROM orth_catalog.price_record WHERE price_id = published_id) THEN
            RETURN false;
        END IF;
    END IF;

    IF action <> 'additional_evidence' THEN
        -- Use the same scope key as the Worker, including the published service-fee basis.
        PERFORM pg_advisory_xact_lock(hashtextextended(json_build_array(proposal.product_system,
            proposal.applicant, proposal.region, to_char(proposal.effective_from, 'YYYY-MM-DD'),
            proposal.service_fee_basis, orth_governance.price_scope_identity(proposal.source,
                proposal.effective_from IS NULL))::text, 0));
        IF EXISTS (
            SELECT 1 FROM orth_catalog.price_record AS p
            WHERE (p.product_system, p.applicant, p.region, p.service_fee_basis) =
                  (proposal.product_system, proposal.applicant, proposal.region, proposal.service_fee_basis)
              AND p.effective_from IS NOT DISTINCT FROM proposal.effective_from
              AND orth_governance.price_scope_identity(p.source, p.effective_from IS NULL) =
                  orth_governance.price_scope_identity(proposal.source, proposal.effective_from IS NULL)
              AND p.price_id IS DISTINCT FROM (proposal.change_request->>'target_price_id')
              AND NOT EXISTS (SELECT 1 FROM orth_catalog.price_record WHERE supersedes_price_id = p.price_id)
        ) THEN
            RETURN false;
        END IF;
    END IF;

    IF action <> 'initial' THEN
        SELECT * INTO target FROM orth_catalog.price_record
        WHERE price_id = proposal.change_request->>'target_price_id' FOR UPDATE;
        IF NOT FOUND OR target.record_version <> (proposal.change_request->>'target_record_version')::integer
            OR EXISTS (SELECT 1 FROM orth_catalog.price_record WHERE supersedes_price_id = target.price_id) THEN
            RETURN false;
        END IF;

        CASE action
        WHEN 'additional_evidence' THEN
            IF (proposal.amount, proposal.product_system, proposal.applicant, proposal.region,
                    proposal.effective_from, proposal.service_fee_basis) IS DISTINCT FROM
               (target.amount, target.product_system, target.applicant, target.region,
                    target.effective_from, target.service_fee_basis)
               OR (
                   EXISTS (SELECT 1 FROM orth_catalog.publication_revision AS r WHERE r.price_id = target.price_id
                       AND (r.source->>'notice_url', r.source->>'attachment_url', r.source->>'sha256',
                            r.source->>'sheet_name', r.source->>'row_number') =
                           (proposal.source->>'notice_url', proposal.source->>'attachment_url', proposal.source->>'sha256',
                            proposal.source->>'sheet_name', proposal.source->>'row_number'))
                   AND NOT EXISTS (
                       SELECT location FROM orth_catalog.governance_locations(proposal.governance) AS next(location)
                       EXCEPT
                       SELECT location FROM orth_catalog.publication_revision AS r
                       CROSS JOIN LATERAL orth_catalog.governance_locations(r.governance) AS previous(location)
                       WHERE r.price_id = target.price_id
                   )
               ) THEN
                RETURN false;
            END IF;
            UPDATE orth_catalog.price_record SET record_version = record_version + 1 WHERE price_id = target.price_id;
            published_id := target.price_id;
        WHEN 'official_correction' THEN
            IF orth_governance.price_scope_identity(proposal.source, false) IS DISTINCT FROM
               orth_governance.price_scope_identity(target.source, false)
               OR (proposal.product_system, proposal.applicant, proposal.region) IS DISTINCT FROM
               (target.product_system, target.applicant, target.region)
               OR (proposal.source->>'notice_url', proposal.source->>'sha256') IS NOT DISTINCT FROM
                  (target.source->>'notice_url', target.source->>'sha256')
               OR (proposal.amount, proposal.effective_from, proposal.service_fee_basis, proposal.source#>>'{procurement_scope,announced_on}') IS NOT DISTINCT FROM
                  (target.amount, target.effective_from, target.service_fee_basis, target.source#>>'{procurement_scope,announced_on}') THEN
                RETURN false;
            END IF;
        WHEN 'platform_correction' THEN
            SELECT current_governance INTO target_governance
            FROM orth_catalog.price_evidence_v1 WHERE price_id = target.price_id;

            -- A correction that changes what evidence applies needs a reviewed replacement or withdrawal.
            IF proposal.governance IS NULL AND target_governance <> '[]'::jsonb AND (
                (proposal.product_system, proposal.applicant, proposal.region, proposal.effective_from) IS DISTINCT FROM
                (target.product_system, target.applicant, target.region, target.effective_from)
                OR (proposal.amount <> target.amount AND EXISTS (
                    SELECT 1 FROM jsonb_array_elements(target_governance) AS evidence(packet)
                    WHERE jsonb_typeof(packet->'related_system') = 'object'
                ))
            ) THEN
                RETURN false;
            END IF;

            IF (proposal.source->>'attachment_url', proposal.source->>'sha256', proposal.source->>'sheet_name',
                proposal.source->>'row_number') IS DISTINCT FROM
               (target.source->>'attachment_url', target.source->>'sha256', target.source->>'sheet_name',
                target.source->>'row_number')
               OR (
                   (proposal.amount, proposal.product_system, proposal.applicant, proposal.region,
                    proposal.effective_from, proposal.service_fee_basis, proposal.source) IS NOT DISTINCT FROM
                   (target.amount, target.product_system, target.applicant, target.region,
                    target.effective_from, target.service_fee_basis, target.source)
                   AND (proposal.governance IS NULL OR jsonb_build_array(proposal.governance) = target_governance)
               ) THEN
                RETURN false;
            END IF;
            UPDATE orth_catalog.price_record
            SET amount = proposal.amount, product_system = proposal.product_system, applicant = proposal.applicant,
                region = proposal.region, effective_from = proposal.effective_from,
                service_fee_basis = proposal.service_fee_basis, source = proposal.source, record_version = record_version + 1
            WHERE price_id = target.price_id;
            published_id := target.price_id;
        ELSE
            RETURN false;
        END CASE;
    END IF;

    IF action IN ('initial', 'official_correction') THEN
        INSERT INTO orth_catalog.price_record
            (price_id, amount, product_system, applicant, region, effective_from,
             service_fee_basis, source, published_by, supersedes_price_id, origin_candidate_id)
        VALUES (published_id, proposal.amount, proposal.product_system, proposal.applicant, proposal.region,
                proposal.effective_from, proposal.service_fee_basis, proposal.source, operator_name, target.price_id, proposal.price_id)
        RETURNING published_at INTO revision_at;
    END IF;

    INSERT INTO orth_catalog.publication_revision
        (price_id, record_version, candidate_id, operation, reason, source, governance, price, published_at, published_by)
    SELECT p.price_id, p.record_version, proposal.price_id, action, proposal.change_request->>'reason', proposal.source,
           proposal.governance, to_jsonb(p) - 'published_at', coalesce(revision_at, clock_timestamp()), operator_name
    FROM orth_catalog.price_v1 AS p
    WHERE p.price_id = published_id;
    RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION orth_catalog.trace_price_scope_conflicts(current_fact jsonb, next_fact jsonb)
RETURNS boolean
LANGUAGE sql STABLE STRICT
SET search_path = pg_catalog, pg_temp
AS $$
    WITH dates AS (
        SELECT (current_fact->>'effective_from')::date AS current_start,
               (current_fact->>'effective_to')::date AS current_end,
               (next_fact->>'effective_from')::date AS next_start,
               (next_fact->>'effective_to')::date AS next_end
    ), non_scope AS (
        SELECT ARRAY['price_id', 'amount', 'evidence', 'original_identifier_ids', 'original_registration_numbers',
            'source_nhsa_20', 'effective_from', 'effective_to', 'effective_to_exclusive',
            'effective_to_basis', 'effective_date_text', 'procurement_scope'] AS fields
    )
    SELECT current_fact->>'price_id' <> next_fact->>'price_id'
       AND (EXISTS (
                SELECT 1
                FROM jsonb_array_elements(current_fact->'evidence') AS original(ref)
                JOIN jsonb_array_elements(next_fact->'evidence') AS proposed(ref)
                  ON (original.ref->>'url', original.ref->>'sha256', original.ref->>'sheet_name', original.ref->>'price_cell') =
                     (proposed.ref->>'url', proposed.ref->>'sha256', proposed.ref->>'sheet_name', proposed.ref->>'price_cell')
            ) OR (
                current_fact - fields = next_fact - fields
                AND orth_governance.price_scope_identity(current_fact, current_start IS NULL) =
                    orth_governance.price_scope_identity(next_fact, next_start IS NULL)
                AND ((current_start IS NOT NULL AND next_start IS NOT NULL
                      AND current_fact->>'effective_to_basis' IN ('known', 'open')
                      AND next_fact->>'effective_to_basis' IN ('known', 'open')
                      AND daterange(current_start, current_end, '[]') && daterange(next_start, next_end, '[]'))
                     OR ((next_fact->>'round_id' IS NOT NULL OR next_start IS NOT NULL OR next_end IS NOT NULL)
                         AND (current_start, current_end, current_fact->>'effective_to_basis')
                             IS NOT DISTINCT FROM (next_start, next_end, next_fact->>'effective_to_basis')))
            ))
    FROM dates CROSS JOIN non_scope;
$$;
