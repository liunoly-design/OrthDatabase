-- Keep an independently published registrant when the same product row names an applicant.
CREATE VIEW orth_catalog.catalog_web_registrant_v1 AS
SELECT identity.kind, identity.namespace, identity.value, source.original_cells->>'G' AS registrant
FROM orth_catalog.catalog_web_identity_v1 AS identity
JOIN orth_catalog.catalog_fact AS fact USING (kind, namespace, value)
JOIN orth_governance.catalog_review AS review ON review.review_id = fact.review_id AND review.published_at IS NOT NULL
JOIN orth_governance.catalog_replay_row AS source
  ON (source.replay_id, source.sheet_name, source.row_number, source.kind, source.value) =
     (review.replay_id, fact.snapshot#>>'{evidence,sheet_name}',
      (fact.snapshot#>>'{evidence,row_number}')::integer, fact.kind, fact.value)
WHERE identity.kind = 'component' AND identity.certificate_number IS NOT NULL
  AND jsonb_typeof(source.original_cells->'G') = 'string'
  AND source.original_cells->>'G' ~ '^[^=[:space:]]'
  AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(fact.snapshot->'identifiers') AS identifier
    WHERE identifier->>'scheme' = 'registration_number'
      AND identifier->>'value' = identity.certificate_number
      AND identifier->>'via_component' IS NULL
      AND jsonb_array_length(COALESCE(identifier->'evidence', '[]')) > 0
  );

REVOKE ALL ON orth_catalog.catalog_web_registrant_v1 FROM PUBLIC;
GRANT SELECT ON orth_catalog.catalog_web_registrant_v1 TO orth_application;
