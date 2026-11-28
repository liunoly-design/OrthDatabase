CREATE OR REPLACE VIEW orth_catalog.price_public_versions_v1 AS
SELECT price_id, record_version, price->>'amount' AS amount, price->>'unit' AS unit,
       to_char(published_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS published_at,
       jsonb_build_object('title', source->>'attachment_title', 'url', source->>'attachment_url',
                          'location', concat_ws(' · ', source->>'sheet_name', source->>'price_cell')) AS attachment,
       operation,
       COALESCE((
         SELECT jsonb_agg(jsonb_build_object('title', reference->>'title', 'url', reference->>'url',
                  'location', concat_ws(' · ', reference->>'section',
                    CASE WHEN reference ? 'page' THEN '第 ' || (reference->>'page') || ' 页' END,
                    reference->>'sheet_name', reference->>'price_cell')) ORDER BY position)
         FROM jsonb_array_elements(
           CASE WHEN jsonb_typeof(governance#>'{category_composition,evidence}') = 'array'
                THEN governance#>'{category_composition,evidence}' ELSE '[]'::jsonb END
           || CASE WHEN jsonb_typeof(governance#>'{related_system,evidence}') = 'object'
                   THEN jsonb_build_array(governance#>'{related_system,evidence}') ELSE '[]'::jsonb END
         ) WITH ORDINALITY as references_in_version(reference, position)
         WHERE reference->>'url' LIKE 'https://%'
       ), '[]'::jsonb) AS evidence
FROM orth_catalog.publication_revision
WHERE source->>'attachment_url' LIKE 'https://%';
