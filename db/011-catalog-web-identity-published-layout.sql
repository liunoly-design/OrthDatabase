-- A published replay may contribute fields when its parser defines the checked workbook layout.
CREATE OR REPLACE VIEW orth_catalog.catalog_web_identity_v1 AS
WITH published_row AS NOT MATERIALIZED (
    SELECT fact.kind, fact.namespace, fact.value, fact.snapshot, source.replay_id, source.original_cells AS cells
    FROM orth_catalog.catalog_fact AS fact
    JOIN orth_governance.catalog_review AS review ON review.review_id = fact.review_id AND review.published_at IS NOT NULL
    JOIN orth_governance.catalog_replay AS replay ON replay.replay_id = review.replay_id
    JOIN orth_governance.catalog_replay_row AS source
      ON (source.replay_id, source.sheet_name, source.row_number, source.kind, source.value) =
         (review.replay_id, fact.snapshot#>>'{evidence,sheet_name}',
          (fact.snapshot#>>'{evidence,row_number}')::integer, fact.kind, fact.value)
    WHERE replay.parser_version = 'joint-catalog-xlsx/1'
      AND fact.snapshot#>>'{evidence,sha256}' = review.replay_id
      AND (fact.kind, source.sheet_name) IN (('component', '产品表'), ('product_spec', '规格型号表'))
      AND source.disposition IN ('pending_review', 'unmatched')
), component AS NOT MATERIALIZED (
    SELECT source.*,
           CASE WHEN source.cells->>'H' ~ '^[^=[:space:]]'
                  AND EXISTS (
                    SELECT 1 FROM jsonb_array_elements(source.snapshot->'identifiers') AS identifier
                    WHERE identifier->>'scheme' = 'registration_number' AND identifier->>'value' = source.cells->>'H'
                      AND identifier->>'via_component' IS NULL
                      AND jsonb_array_length(COALESCE(identifier->'evidence', '[]')) > 0
                  )
                THEN source.cells->>'H' END AS certificate_number
    FROM published_row AS source WHERE kind = 'component'
)
SELECT component.kind, component.namespace, component.value,
       CASE WHEN jsonb_typeof(cells->'J') = 'string' AND cells->>'J' ~ '^[^=[:space:]]' THEN cells->>'J' END AS category,
       CASE WHEN jsonb_typeof(cells->'B') = 'string' AND cells->>'B' ~ '^[^=[:space:]]' THEN cells->>'B'
            WHEN certificate_number IS NOT NULL AND jsonb_typeof(cells->'G') = 'string'
              AND cells->>'G' ~ '^[^=[:space:]]' THEN cells->>'G' END AS enterprise,
       CASE WHEN jsonb_typeof(cells->'B') = 'string' AND cells->>'B' ~ '^[^=[:space:]]' THEN '申报企业'
            WHEN certificate_number IS NOT NULL AND jsonb_typeof(cells->'G') = 'string'
              AND cells->>'G' ~ '^[^=[:space:]]' THEN '医疗器械注册人' END AS enterprise_role,
       certificate_number,
       CASE WHEN certificate_number IS NOT NULL AND jsonb_typeof(cells->'F') = 'string'
              AND cells->>'F' ~ '^[^=[:space:]]' THEN cells->>'F' END AS certificate_name,
       snapshot->'evidence' || jsonb_build_object('cells', to_jsonb(ARRAY(
         SELECT col || (snapshot#>>'{evidence,row_number}') FROM unnest(ARRAY['B','F','G','H','J']) AS col
         WHERE jsonb_typeof(cells->col) = 'string' AND cells->>col ~ '^[^=[:space:]]'
       ))) AS identity_evidence,
       NULL::jsonb AS certificate_evidence
FROM component
UNION ALL
SELECT specification.kind, specification.namespace, specification.value,
       (SELECT specification.cells->>col FROM unnest(ARRAY['J','I','H']) WITH ORDINALITY AS c(col, seq)
        WHERE jsonb_typeof(specification.cells->col) = 'string'
          AND specification.cells->>col ~ '^[^=[:space:]]' ORDER BY seq LIMIT 1),
       CASE WHEN jsonb_typeof(component.cells->'G') = 'string' AND component.cells->>'G' ~ '^[^=[:space:]]'
            THEN component.cells->>'G' END,
       CASE WHEN jsonb_typeof(component.cells->'G') = 'string' AND component.cells->>'G' ~ '^[^=[:space:]]'
            THEN '医疗器械注册人' END,
       component.certificate_number,
       CASE WHEN jsonb_typeof(component.cells->'F') = 'string' AND component.cells->>'F' ~ '^[^=[:space:]]'
            THEN component.cells->>'F' END,
       specification.snapshot->'evidence' || jsonb_build_object('cells', to_jsonb(ARRAY(
         SELECT col || (specification.snapshot#>>'{evidence,row_number}') FROM unnest(ARRAY['H','I','J','Q']) AS col
         WHERE jsonb_typeof(specification.cells->col) = 'string' AND specification.cells->>col ~ '^[^=[:space:]]'
       ))),
       component.snapshot->'evidence' || jsonb_build_object('cells', to_jsonb(ARRAY(
         SELECT col || (component.snapshot#>>'{evidence,row_number}') FROM unnest(ARRAY['F','G','H']) AS col
         WHERE jsonb_typeof(component.cells->col) = 'string' AND component.cells->>col ~ '^[^=[:space:]]'
       )))
FROM published_row AS specification
LEFT JOIN component
  ON (component.namespace, component.value) = (specification.snapshot#>>'{component,namespace}', specification.snapshot#>>'{component,value}')
 AND component.replay_id = specification.replay_id
 AND component.certificate_number = specification.cells->>'Q'
 AND EXISTS (
   SELECT 1 FROM jsonb_array_elements(specification.snapshot->'identifiers') AS identifier
   WHERE identifier->>'scheme' = 'registration_number' AND identifier->>'value' = component.certificate_number
     AND identifier->>'via_component' IS NULL
     AND jsonb_array_length(COALESCE(identifier->'evidence', '[]')) > 0
 )
WHERE specification.kind = 'product_spec';
