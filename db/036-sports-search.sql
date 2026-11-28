-- Global tag enumeration advances to the next indexed value.
DROP INDEX orth_catalog.price_search_round_group_region;
CREATE INDEX price_search_round_group_region
    ON orth_catalog.price_record
    ((CASE WHEN source ? 'sports_award' THEN 'GH-HD2023-1'
        WHEN source ? 'spine_award' THEN 'GH-HD2022-1'
        ELSE coalesce(source#>>'{system_award,round_id}', source#>>'{procurement_scope,round_id}', 'GH-HD2024-1') END),
     published_group, region, price_id);
CREATE INDEX price_search_unit
    ON orth_catalog.price_record ((coalesce(source#>>'{sports_award,unit}', source#>>'{trauma_award,unit}',
        source#>>'{spine_award,unit}', '元/套')));
CREATE INDEX price_search_pack
    ON orth_catalog.price_record (((source#>>'{sports_award,pack_quantity}')::integer))
    WHERE source#>>'{sports_award,pack_quantity}' IS NOT NULL;

CREATE FUNCTION orth_catalog.reviewed_price_group(original_rows jsonb, source jsonb)
RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
    SELECT CASE WHEN source#>>'{sports_award,basis}' IN ('national_category', 'national_supply') THEN
        CASE WHEN original_rows #>> '{0,cells,2}' = '竞价单元'
            AND original_rows #>> '{1,number}' = source->>'row_number'
            AND original_rows #>> '{1,cells,2}' = source#>>'{sports_award,bidding_group}'
            AND original_rows #>> '{1,cells,2}' IN ('A', 'B')
            THEN original_rows #>> '{1,cells,2}' END
        ELSE orth_catalog.hunan_joint_group(original_rows, source) END;
$$;
REVOKE ALL ON FUNCTION orth_catalog.reviewed_price_group(jsonb, jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION orth_catalog.set_published_price_group()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    SELECT orth_catalog.reviewed_price_group(candidate.original_rows, candidate.source) INTO NEW.published_group
    FROM orth_governance.import_candidate AS candidate
    WHERE candidate.price_id = NEW.origin_candidate_id;
    RETURN NEW;
END;
$$;

UPDATE orth_catalog.price_record AS price
SET published_group = orth_catalog.reviewed_price_group(candidate.original_rows, candidate.source)
FROM orth_governance.import_candidate AS candidate
WHERE candidate.price_id = price.origin_candidate_id AND price.source = candidate.source
    AND price.source#>>'{sports_award,basis}' IN ('national_category', 'national_supply');

UPDATE orth_catalog.procurement_event
SET evidence = evidence || jsonb_build_object('execution_end_basis', CASE event_id
    WHEN 'sports-shenzhen-2024' THEN '第二节明确自2024年5月31日起执行两年，据此推算排他止日。'
    ELSE '第二、三节明确自2024年5月15日起执行两年，据此推算排他止日。' END)
WHERE event_id IN ('sports-qinghai-2024', 'sports-shenzhen-2024');
