-- Field decisions augment the published product. Its snapshot and source cells remain immutable.
CREATE FUNCTION orth_catalog.specification_display_v1(raw text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, pg_temp AS $$
    SELECT CASE WHEN cleaned = '' OR cleaned LIKE '=%' OR translate(raw, chr(9), '') ~ '[[:cntrl:]]' THEN NULL
      ELSE regexp_replace(regexp_replace(regexp_replace(translate(cleaned, '（）', '()'), '\( +', '(', 'g'),
             ' +\)', ')', 'g'), '(?<![a-z0-9.])([0-9]+(?:\.[0-9]+)?) *(mm|cm)(?![a-z0-9])', '\1 \2', 'gi') END
    FROM (SELECT btrim(regexp_replace(raw, U&'[\0009\0020\00A0\1680\2000-\200A\202F\205F\3000]+', ' ', 'g')) AS cleaned) AS input
$$;

CREATE VIEW orth_catalog.catalog_field_target_v1 AS
SELECT source.*, orth_catalog.specification_display_v1(source.raw_specification) AS candidate
FROM (
    SELECT 'hc_' || md5(jsonb_build_array(f.kind, f.namespace, f.value)::text) AS id,
           f.namespace, f.value, md5(f.snapshot::text) AS source_revision, f.snapshot,
           f.snapshot->>'name' AS name, f.snapshot->>'model' AS model, f.snapshot->>'specification' AS original_display,
           f.snapshot#>>'{scope,source_version}' AS source_version, f.snapshot->'evidence' AS evidence,
           CASE WHEN review.replay_id = f.snapshot#>>'{evidence,sha256}'
                  AND row.sheet_name = '规格型号表'
                  AND replay.parser_version = 'joint-catalog-xlsx/1'
                  AND jsonb_typeof(row.original_cells->'N') = 'string'
                THEN row.original_cells->>'N' END AS raw_specification
    FROM orth_catalog.catalog_fact f
    JOIN orth_governance.catalog_review review USING (review_id)
    JOIN orth_governance.catalog_replay replay USING (replay_id)
    LEFT JOIN orth_governance.catalog_replay_row row
      ON (row.replay_id, row.sheet_name, row.row_number, row.kind, row.value) =
         (review.replay_id, f.snapshot#>>'{evidence,sheet_name}',
          (f.snapshot#>>'{evidence,row_number}')::integer, f.kind, f.value)
    WHERE f.kind = 'product_spec'
) AS source;

-- Verified current-code evidence carried forward from the existing customer archive crosswalk.
CREATE TABLE orth_catalog.catalog_field_registry (
    namespace text NOT NULL,
    value text NOT NULL,
    model text NOT NULL,
    specification text NOT NULL,
    registration text NOT NULL,
    company text NOT NULL,
    code text NOT NULL CHECK (code ~ '^C[0-9]{26}$'),
    version text NOT NULL CHECK (version ~ '^[0-9]{8}$'),
    classification jsonb NOT NULL,
    PRIMARY KEY (namespace, value, version),
    CHECK (version = classification->>'version')
);

CREATE VIEW orth_catalog.catalog_field_registry_v1 AS
SELECT t.id, r.code, r.company, r.classification AS business,
       'registry:' || (r.classification->>'version') || ':' || r.code AS source_key
FROM orth_catalog.catalog_field_target_v1 t
JOIN orth_catalog.catalog_field_registry r
  ON (t.namespace, t.value, t.model, t.original_display) = (r.namespace, r.value, r.model, r.specification)
WHERE EXISTS (
    SELECT 1 FROM jsonb_array_elements(t.snapshot->'identifiers') AS identifier
    WHERE identifier->>'scheme' = 'registration_number' AND identifier->>'value' = r.registration
      AND identifier->>'via_component' IS NULL AND jsonb_array_length(identifier->'evidence') > 0
);

-- An operator-entered MD5 is intake metadata. This table holds independently read notice values.
CREATE TABLE orth_catalog.catalog_field_pdf_source (
    version text NOT NULL,
    notice_url text NOT NULL,
    original_url text NOT NULL,
    md5 text NOT NULL CHECK (md5 ~ '^[a-f0-9]{32}$'),
    PRIMARY KEY (version, notice_url, original_url)
);

INSERT INTO orth_catalog.catalog_field_pdf_source (version, notice_url, original_url, md5)
VALUES ('20261120', 'https://code.nhsa.gov.cn/search.html?sysflag=1406',
        'https://code.nhsa.gov.cn/file/attachment/downloadFileByUser.html?fileName=0514E0884BC376B2E8064F3B1D388929EAE01400A914D32A293EFFC735F6EA411300C8054878150BAA2962F68F0AEB3A2147EA15AF1CDA4060691A7DC4FE92EC&path=4213183A94D948BA1C9EE5F4308CA33F8C33828FE960374C1F3DC0937F202512DABDDB317BB25D3531BC39489978A1D454484A6094808DB06B498BF95456B43FBE9A0901B00D8A675553C3FC4C73546A',
        'a006c0e4aef00390b2b22521956f191a');

CREATE VIEW orth_catalog.catalog_field_summary_v1 AS
SELECT b.id::text || '.' || r.ordinal AS id, r.code, b.version, b.title,
       b.notice_url AS notice, r.name, r.company, r.issues,
       r.status AS "rowStatus", b.status AS "batchStatus", b.id AS batch, r.location, r.ordinal, r.search_text,
       (trusted.md5 IS NOT NULL AND trusted.md5 = b.md5 AND trusted.md5 = b.expected_md5) AS "officialChecksum",
       jsonb_build_object('expected', b.expected_md5, 'received', b.md5, 'sha256', b.sha256) AS checksum,
       fields.value->>'generic_code' AS generic_code,
       (SELECT string_agg(regexp_replace(fields.value->>section, '^[0-9]+-', ''), '/' ORDER BY position)
        FROM unnest(ARRAY['category_1','category_2','category_3','generic_category','material','characteristic'])
          WITH ORDINALITY AS path(section, position)) AS path
FROM orth_governance.nhsa_batch b
JOIN orth_governance.nhsa_record r ON r.batch_id = b.id
LEFT JOIN orth_catalog.catalog_field_pdf_source trusted
  ON (trusted.version, trusted.notice_url, trusted.original_url) = (b.version, b.notice_url, b.original_url)
CROSS JOIN LATERAL (
    SELECT jsonb_object_agg(column_info->>'target', btrim(r.raw->>(position::integer-1))) AS value
    FROM jsonb_array_elements(b.columns) WITH ORDINALITY AS c(column_info, position)
    WHERE column_info->>'target' IS NOT NULL AND column_info->>'issue' IS NULL
) AS fields
WHERE b.kind = 'summary' AND r.code IS NOT NULL;

CREATE VIEW orth_catalog.catalog_field_match_v1 AS
SELECT registry.id AS target_id, summary.id AS source_key, registry.code AS registry_code,
       registry.business || jsonb_build_object('generic_code', summary.generic_code, 'source',
           jsonb_build_object('url', summary.notice, 'title', summary.title, 'location', '批次 ' || summary.version || ' · 20 位汇总')) AS business,
       jsonb_build_object('record', registry.business->'source', 'code', registry.code,
           'selected', jsonb_build_object('id', summary.id, 'location', summary.location, 'checksum', summary.checksum)) AS proof
FROM orth_catalog.catalog_field_registry_v1 registry
JOIN orth_catalog.catalog_field_summary_v1 summary
  ON (summary.version, summary.code, summary.company, summary.path, summary.name) =
     (registry.business->>'version', registry.business->>'aggregate_code', registry.company,
      registry.business->>'path', registry.business->>'generic_name')
WHERE summary."rowStatus" = 'classification' AND summary."batchStatus" = 'confirmed'
  AND summary."officialChecksum" AND summary.generic_code ~ '^[0-9]{6}$';

CREATE TABLE orth_catalog.catalog_field_release (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    namespace text NOT NULL,
    value text NOT NULL,
    field text NOT NULL CHECK (field IN ('specification', 'classification')),
    source_revision text NOT NULL CHECK (source_revision ~ '^[0-9a-f]{32}$'),
    source_key text NOT NULL,
    rule_version text NOT NULL,
    original_value jsonb NOT NULL,
    business_value jsonb NOT NULL,
    evidence jsonb NOT NULL,
    published_by text NOT NULL,
    published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (namespace, value, field, source_revision, source_key, rule_version),
    CHECK ((field = 'specification' AND jsonb_typeof(business_value) = 'string' AND jsonb_typeof(original_value) = 'string')
        OR (field = 'classification' AND jsonb_typeof(business_value) = 'object' AND
            business_value ?& ARRAY['aggregate_code','category_code','path','generic_name','generic_code','version','source']
            AND business_value->>'aggregate_code' ~ '^C[0-9]{19}$'
            AND business_value->>'category_code' = left(business_value->>'aggregate_code', 7)))
);
CREATE INDEX catalog_field_release_latest
    ON orth_catalog.catalog_field_release (namespace, value, source_revision, field, id DESC);

CREATE VIEW orth_catalog.catalog_field_current_v1 AS
SELECT DISTINCT ON (namespace, value, source_revision, field) *
FROM orth_catalog.catalog_field_release
ORDER BY namespace, value, source_revision, field, id DESC;

CREATE VIEW orth_catalog.catalog_field_v1 AS
SELECT release.namespace, release.value,
       max(business_value #>> '{}') FILTER (WHERE field = 'specification') AS specification,
       (jsonb_agg(business_value) FILTER (WHERE field = 'classification'))->0 AS classification
FROM orth_catalog.catalog_field_current_v1 release
JOIN orth_catalog.catalog_fact fact
  ON (fact.kind, fact.namespace, fact.value) = ('product_spec', release.namespace, release.value)
 AND md5(fact.snapshot::text) = release.source_revision
GROUP BY release.namespace, release.value;

CREATE FUNCTION orth_catalog.publish_catalog_field(target_namespace text, target_value text, target_field text,
    expected_source text, requested_source text, operator_name text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    target orth_catalog.catalog_field_target_v1%ROWTYPE;
    released jsonb;
    original jsonb;
    business jsonb;
    proof jsonb;
    rule text;
    resolved_source text;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('catalog-field:' || target_field || ':hc_' ||
        md5(jsonb_build_array('product_spec', target_namespace, target_value)::text), 0));
    -- Serialize with a concurrent catalog publication and re-read authoritative evidence here.
    PERFORM 1 FROM orth_catalog.catalog_fact
    WHERE (kind, namespace, value) = ('product_spec', target_namespace, target_value)
      AND md5(snapshot::text) = expected_source
    FOR SHARE;
    IF NOT FOUND THEN RETURN false; END IF;
    SELECT * INTO target FROM orth_catalog.catalog_field_target_v1
    WHERE (namespace, value) = (target_namespace, target_value);

    IF target_field = 'specification' THEN
        IF target.candidate IS NULL OR target.candidate IS NOT DISTINCT FROM target.original_display THEN RETURN false; END IF;
        resolved_source := target.source_revision;
        rule := 'specification-display/1';
        original := to_jsonb(target.raw_specification);
        business := to_jsonb(target.candidate);
        proof := jsonb_build_object('sourceVersion', target.source_version, 'reference', target.evidence);
    ELSIF target_field = 'classification' THEN
        rule := 'nhsa-classification-match/1';
        IF requested_source = 'registry' THEN
            SELECT registry.source_key, registry.business,
                   jsonb_build_object('record', registry.business->'source', 'code', registry.code)
            INTO resolved_source, business, proof
            FROM orth_catalog.catalog_field_registry_v1 registry WHERE id = target.id
            ORDER BY registry.business->>'version' DESC, registry.code LIMIT 1;
        ELSE
            SELECT matched.source_key, matched.business, matched.proof INTO resolved_source, business, proof
            FROM orth_catalog.catalog_field_match_v1 matched
            WHERE (matched.target_id, matched.source_key) = (target.id, requested_source);
        END IF;
        IF business IS NULL THEN RETURN false; END IF;
        SELECT business_value INTO released FROM orth_catalog.catalog_field_current_v1
        WHERE (namespace, value, source_revision, field) = (target_namespace, target_value, expected_source, target_field);
        IF business->>'version' < released->>'version' OR
           (business->>'version' = released->>'version' AND released->>'generic_code' IS NOT NULL AND
               released->>'generic_code' IS DISTINCT FROM business->>'generic_code') THEN RETURN false; END IF;
        original := business;
    ELSE
        RETURN false;
    END IF;

    INSERT INTO orth_catalog.catalog_field_release (namespace, value, field, source_revision, source_key,
        rule_version, original_value, business_value, evidence, published_by)
    VALUES (target_namespace, target_value, target_field, expected_source, resolved_source,
        rule, original, business, proof, operator_name)
    ON CONFLICT (namespace, value, field, source_revision, source_key, rule_version) DO NOTHING;
    RETURN FOUND;
END;
$$;

REVOKE ALL ON orth_catalog.catalog_field_registry, orth_catalog.catalog_field_registry_v1, orth_catalog.catalog_field_pdf_source,
    orth_catalog.catalog_field_summary_v1, orth_catalog.catalog_field_match_v1, orth_catalog.catalog_field_target_v1,
    orth_catalog.catalog_field_release, orth_catalog.catalog_field_current_v1, orth_catalog.catalog_field_v1 FROM PUBLIC;
GRANT SELECT ON orth_catalog.catalog_field_target_v1, orth_catalog.catalog_field_current_v1,
    orth_catalog.catalog_field_summary_v1, orth_catalog.catalog_field_registry_v1,
    orth_catalog.catalog_field_match_v1 TO orth_governance, orth_publisher;
REVOKE ALL ON FUNCTION orth_catalog.specification_display_v1(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orth_catalog.specification_display_v1(text) TO orth_governance, orth_publisher;
REVOKE ALL ON FUNCTION orth_catalog.publish_catalog_field(text,text,text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orth_catalog.publish_catalog_field(text,text,text,text,text,text) TO orth_publisher;
GRANT SELECT ON orth_catalog.catalog_field_v1 TO orth_application;
