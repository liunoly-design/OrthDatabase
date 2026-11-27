-- Read only the named public columns of the exact version and row that backs a published object.
CREATE VIEW orth_catalog.catalog_web_identity_v1 AS
WITH published_row AS NOT MATERIALIZED (
    SELECT fact.kind, fact.namespace, fact.value, fact.snapshot, source.original_cells AS cells
    FROM orth_catalog.catalog_fact AS fact
    JOIN orth_governance.catalog_review AS review ON review.review_id = fact.review_id AND review.published_at IS NOT NULL
    JOIN orth_governance.catalog_replay_row AS source
      ON (source.replay_id, source.sheet_name, source.row_number, source.kind, source.value) =
         (review.replay_id, fact.snapshot#>>'{evidence,sheet_name}',
          (fact.snapshot#>>'{evidence,row_number}')::integer, fact.kind, fact.value)
    WHERE review.replay_id = 'b07e64d985de3b0e4436c3cad9cccaf56ba6adf71a45ffb5a4ab76c98baa3d5a'
      AND fact.snapshot#>>'{evidence,sha256}' = review.replay_id
      AND (fact.kind, source.sheet_name) IN (('component', '产品表'), ('product_spec', '规格型号表'))
      AND source.disposition IN ('pending_review', 'unmatched')
), component AS NOT MATERIALIZED (
    SELECT source.*,
           CASE WHEN source.cells->>'H' ~ '^[^=[:space:]]'
                  AND source.snapshot->'identifiers' @> jsonb_build_array(jsonb_build_object(
                      'scheme', 'registration_number', 'value', source.cells->>'H'))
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
 AND component.certificate_number = specification.cells->>'Q'
 AND specification.snapshot->'identifiers' @> jsonb_build_array(jsonb_build_object(
        'scheme', 'registration_number', 'value', component.certificate_number))
WHERE specification.kind = 'product_spec';

REVOKE ALL ON orth_catalog.catalog_web_identity_v1 FROM PUBLIC;
GRANT SELECT ON orth_catalog.catalog_web_identity_v1 TO orth_application;

-- The original award file is the same embedded results table retained by governance.
UPDATE orth_catalog.procurement_event
SET evidence = jsonb_set(evidence, '{attachments,0,sha256}',
    '"196f5cbee0714cbb95d42a7a0538461135b1e88e535f549169d6cc07e06a0a8e"'::jsonb)
WHERE event_id = 'gh-hd2024-1-award'
  AND evidence#>>'{attachments,0,url}' = 'https://hc.tjmpc.cn:10128/public/show14438.html';
