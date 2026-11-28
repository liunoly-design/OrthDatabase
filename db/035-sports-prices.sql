ALTER TABLE orth_governance.collection_task DROP CONSTRAINT collection_task_row_number_check;
ALTER TABLE orth_governance.collection_task ADD CHECK (row_number >= 2 OR
    (row_number = 1 AND parser_version = 'sports-award/1' AND sheet_name ~ '^PDF 第 [1-9][0-9]* 页$'));

CREATE OR REPLACE VIEW orth_catalog.price_v1 AS
SELECT 1 AS contract_version, price_id, record_version, 'published'::text AS record_status,
       supersedes_price_id,
       CASE WHEN source ? 'sports_award' THEN 'GH-HD2023-1'
            WHEN source ? 'spine_award' THEN 'GH-HD2022-1'
            ELSE coalesce(source#>>'{system_award,round_id}', source#>>'{procurement_scope,round_id}', 'GH-HD2024-1') END AS round_id,
       amount::text AS amount, 'CNY'::text AS currency, coalesce(source#>>'{sports_award,unit}', source#>>'{trauma_award,unit}', source#>>'{spine_award,unit}', '元/套') AS unit,
       '正式中选价'::text AS price_type,
       coalesce(source#>>'{spine_award,subject_kind}', CASE WHEN source#>>'{sports_award,basis}' IN ('local_component', 'local_supplement') OR source ? 'trauma_award' THEN 'component'
         WHEN source ? 'system_award' THEN 'kit' ELSE 'kit_category' END) AS subject_kind,
       product_system, applicant, NULL::text AS product_spec_id,
       coalesce(source#>>'{system_award,system_code}', CASE WHEN source#>>'{spine_award,subject_kind}' = 'kit'
         THEN source#>>'{spine_award,subject_code}' END) AS kit_version_id,
       (source#>>'{sports_award,pack_quantity}')::integer AS pack_quantity, region, NULL::text AS hospital_id,
       to_char(effective_from, 'YYYY-MM-DD') AS effective_from, source#>>'{sports_award,effective_to}' AS effective_to,
       service_fee_basis, source,
       to_char(published_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS published_at
FROM orth_catalog.price_record;

CREATE OR REPLACE FUNCTION orth_governance.price_scope_identity(provenance jsonb, include_announced boolean)
RETURNS jsonb
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
    SELECT jsonb_build_array(provenance#>>'{procurement_scope,tier}',
        provenance#>>'{procurement_scope,round_id}', provenance#>>'{procurement_scope,coverage}',
        provenance#>>'{procurement_scope,alliance_name}',
        CASE WHEN include_announced THEN provenance#>>'{procurement_scope,announced_on}' END)
        || CASE
            WHEN provenance ? 'sports_award' THEN jsonb_build_array(
                provenance#>>'{sports_award,basis}', provenance#>>'{sports_award,category}',
                provenance#>>'{sports_award,category_number}', provenance#>>'{sports_award,bidding_group}',
                provenance#>>'{sports_award,registrant}', provenance#>>'{sports_award,registration}',
                provenance#>>'{sports_award,product_code}', provenance#>>'{sports_award,model}',
                provenance#>>'{sports_award,unit}', provenance#>>'{sports_award,pack_quantity}')
            WHEN provenance ? 'spine_award' THEN jsonb_build_array(
                'GH-HD2022-1', provenance#>>'{spine_award,subject_kind}', provenance#>>'{spine_award,subject_code}',
                provenance#>>'{spine_award,parent_system_code}', provenance#>>'{spine_award,bidding_group}',
                provenance#>>'{spine_award,qualification}', provenance#>>'{spine_award,unit}')
            WHEN provenance ? 'trauma_award' THEN jsonb_build_array(
                provenance#>>'{trauma_award,component_code}', provenance#>>'{trauma_award,specification_code}',
                provenance#>>'{trauma_award,specification}', provenance#>>'{trauma_award,model}',
                provenance#>>'{trauma_award,registration}', provenance#>>'{trauma_award,material}',
                provenance#>>'{trauma_award,manufacturer}', provenance#>>'{trauma_award,category}',
                provenance#>>'{trauma_award,unit}')
            WHEN provenance ? 'system_award' THEN jsonb_build_array(
                provenance#>>'{system_award,round_id}', provenance#>>'{system_award,system_code}')
            ELSE '[]'::jsonb
        END
$$;

CREATE OR REPLACE VIEW orth_catalog.catalog_price_v1 AS
SELECT price_id, (to_jsonb(price) - 'published_at') ||
    CASE WHEN subject_kind = 'component' THEN jsonb_build_object(
        'component', jsonb_build_object(
            'namespace', CASE WHEN source#>>'{sports_award,basis}' = 'local_supplement' THEN 'sports-supplement-model'
                WHEN source ? 'sports_award' THEN 'sports-national-component'
                WHEN source ? 'trauma_award' THEN 'trauma-alliance-component' ELSE 'beijing-spine-component' END,
            'value', coalesce(source#>>'{sports_award,product_code}', source#>>'{sports_award,model}', source#>>'{trauma_award,component_code}', source#>>'{spine_award,subject_code}')),
        'evidence', jsonb_build_array(jsonb_build_object(
            'title', source->>'attachment_title', 'url', source->>'attachment_url',
            'notice_url', source->>'notice_url', 'sha256', source->>'sha256',
            'sheet_name', source->>'sheet_name', 'row_number', source->'row_number',
            'cells', CASE
              WHEN source#>>'{procurement_scope,round_id}' = 'LH-HD2023-12' THEN jsonb_build_array('A', 'B', 'C', 'H', 'J', 'K', 'M', 'W', 'X', 'Y', 'Z')
              WHEN source#>>'{sports_award,basis}' = 'local_supplement' THEN jsonb_build_array('A','B','C','D','E','F','G','H')
              WHEN source#>>'{sports_award,basis}' = 'local_component' THEN
                CASE WHEN region = '青海省' THEN jsonb_build_array('C','D','E','F','I','K','M','N','O')
                     ELSE jsonb_build_array('C','D','E','F','I','J','L','M','N') END
              WHEN source ? 'trauma_award' THEN jsonb_build_array('A', 'B', 'E', 'F', 'H', 'I', 'J', 'K', 'L', 'M')
              ELSE jsonb_build_array('B', 'K', 'L', 'M', 'X', 'AC') END, 'price_cell', source->>'price_cell')))
    ELSE '{}'::jsonb END AS snapshot
FROM orth_catalog.price_v1 AS price
UNION ALL
SELECT price_id, snapshot || '{"contract_version":1,"subject_kind":"component","currency":"CNY"}'::jsonb
FROM orth_catalog.component_price_v1
UNION ALL
SELECT price_id, snapshot || jsonb_build_object('contract_version', 1, 'subject_kind', 'product_spec',
       'currency', 'CNY', 'product_spec_id', spec_id)
FROM orth_catalog.specification_price_v1;

CREATE OR REPLACE VIEW orth_catalog.procurement_price_v1 AS
WITH RECURSIVE direct_execution AS (
    SELECT price.price_id, execution.event_id
    FROM orth_catalog.price_v1 AS price
    JOIN orth_catalog.procurement_event AS execution
      ON execution.event_type IN ('local_execution', 'award_supplement')
     AND execution.round_id = price.round_id AND execution.region = price.region
     AND execution.notice_url = price.source->>'notice_url'
     AND to_char(execution.effective_from, 'YYYY-MM-DD') = price.effective_from
    WHERE (execution.event_type <> 'award_supplement' OR
      price.source#>>'{sports_award,basis}' = 'local_supplement' AND
      execution.evidence->'attachments' @> jsonb_build_array(jsonb_build_object(
          'url', price.source->>'attachment_url', 'sha256', price.source->>'sha256')))
      AND (execution.price_disclosure <> 'referenced' OR EXISTS (
        SELECT 1 FROM orth_catalog.procurement_event AS award
        WHERE award.event_id = execution.evidence->>'referenced_award_event_id'
          AND award.round_id = execution.round_id AND award.event_type = 'official_award'
          AND award.evidence->'attachments' @> jsonb_build_array(
              jsonb_build_object('url', price.source->>'attachment_url')
          )
    ))
), execution_link AS (
    SELECT price_id, event_id FROM direct_execution
    UNION ALL

    -- A formal correction can carry a new notice and start date within the same local policy window.
    SELECT successor.price_id, link.event_id
    FROM execution_link AS link
    JOIN orth_catalog.procurement_event_v1 AS execution USING (event_id)
    JOIN orth_catalog.price_v1 AS successor ON successor.supersedes_price_id = link.price_id
    WHERE successor.round_id = execution.round_id AND successor.region = execution.region
      AND successor.effective_from >= execution.effective_from
      AND (execution.effective_to IS NULL OR successor.effective_from < execution.effective_to)
      AND NOT EXISTS (SELECT 1 FROM direct_execution WHERE price_id = successor.price_id)
), correction_dates AS (
    -- Propagate the earliest start from the latest correction back through its predecessors.
    SELECT latest.price_id, latest.supersedes_price_id, latest.effective_from AS earliest_from
    FROM orth_catalog.price_v1 AS latest
    WHERE latest.supersedes_price_id IS NOT NULL
      AND NOT EXISTS (
          SELECT 1 FROM orth_catalog.price_v1 AS successor WHERE successor.supersedes_price_id = latest.price_id
      )

    UNION ALL

    SELECT prior.price_id, prior.supersedes_price_id, LEAST(prior.effective_from, trail.earliest_from)
    FROM correction_dates AS trail
    JOIN orth_catalog.price_v1 AS prior ON prior.price_id = trail.supersedes_price_id
    WHERE prior.supersedes_price_id IS NOT NULL
)
SELECT price.price_id, execution.categories, price.region, price.round_id,
       price.effective_from, valid_period.applicable_to,
       to_jsonb(price) - 'product_alias' || jsonb_build_object(
           'superseded_by_price_id', replacement.price_id, 'execution', to_jsonb(execution),
           'applicable_to', valid_period.applicable_to
       ) AS result
FROM orth_catalog.price_search_v1 AS price
JOIN execution_link USING (price_id)
JOIN orth_catalog.procurement_event_v1 AS execution USING (event_id)
LEFT JOIN correction_dates AS replacement ON replacement.supersedes_price_id = price.price_id
CROSS JOIN LATERAL (
    SELECT LEAST(price.effective_to, execution.effective_to, replacement.earliest_from) AS applicable_to
) AS valid_period;
