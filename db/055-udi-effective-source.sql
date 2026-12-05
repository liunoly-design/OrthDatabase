-- Official record keys are stable across a version or DI correction. The old
-- issuer/DI hash remains a lookup alias for existing archive URLs.
CREATE FUNCTION orth_catalog.udi_device_id(record_key text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path TO pg_catalog, pg_temp AS $$
    SELECT 'udi_' || md5(jsonb_build_array('nmpa-device-key'::text, record_key)::text)
$$;

CREATE FUNCTION orth_catalog.udi_issuer_di_id(issuer text, di text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path TO pg_catalog, pg_temp AS $$
    SELECT 'udi_' || md5(jsonb_build_array('nmpa'::text, upper(issuer COLLATE "C"), di)::text)
$$;

CREATE FUNCTION orth_catalog.udi_reported_codes(raw text) RETURNS text[]
LANGUAGE sql IMMUTABLE STRICT SET search_path TO pg_catalog, pg_temp AS $$
    SELECT ARRAY(SELECT DISTINCT code
        FROM regexp_split_to_table(raw, '[[:space:],，;；、]+') AS codes(code)
        WHERE code ~ '^C[0-9]{26}$' ORDER BY code)
$$;

CREATE INDEX udi_archive_system_id ON orth_governance.udi_archive_record
    (orth_catalog.udi_device_id(record_key)) WHERE cardinality(issues) = 0;
CREATE INDEX udi_archive_issuer_di_id ON orth_governance.udi_archive_record
    (orth_catalog.udi_issuer_di_id(business->>'issuer', di)) WHERE cardinality(issues) = 0;
CREATE INDEX udi_archive_reported_codes ON orth_governance.udi_archive_record
    USING gin (orth_catalog.udi_reported_codes(reported_insurance))
    WHERE cardinality(issues) = 0 AND reported_insurance <> '';

CREATE VIEW orth_catalog.udi_production_current_v1 AS
WITH RECURSIVE lineage(release_id,id,batch_id,predecessor,depth) AS (
    SELECT h.release_id,r.id,r.batch_id,r.predecessor,0
    FROM orth_catalog.udi_production_head h
    JOIN orth_catalog.udi_production_release r ON r.id=h.release_id
    WHERE h.scope='production'
    UNION ALL
    SELECT l.release_id,r.id,r.batch_id,r.predecessor,l.depth+1
    FROM lineage l JOIN orth_catalog.udi_production_release r ON r.id=l.predecessor
)
SELECT l.release_id, r.record_key AS device_key, orth_catalog.udi_device_id(r.record_key) AS system_id,
    orth_catalog.udi_issuer_di_id(r.business->>'issuer',r.di) AS alias_id, r.di, r.package_dis,
    orth_catalog.udi_reported_codes(r.reported_insurance) AS codes, r.reported_insurance,
    r.business || jsonb_build_object('source', jsonb_build_object(
        'title', '国家药监局 UDI 数据发布包', 'url', o.original_url,
        'location', concat(coalesce(o.nested_archive || ' / ', ''), p.member, ' · device 第 ', r.ordinal, ' 条')),
        'correction', r.correction_order::text) AS business,
    r.batch_id, r.part, r.ordinal, r.version_order, r.correction_order, r.association_basis
FROM lineage l
JOIN orth_governance.udi_archive_batch b ON b.id = l.batch_id
JOIN orth_governance.udi_archive_record r ON r.batch_id = l.batch_id
JOIN orth_governance.udi_archive_part p ON p.batch_id=r.batch_id AND p.part=r.part
CROSS JOIN LATERAL (
    SELECT o.original_url, o.nested_archive FROM orth_governance.udi_archive_origin o
    WHERE o.batch_id=r.batch_id ORDER BY o.id LIMIT 1
) o
WHERE cardinality(r.issues)=0
AND (b.kind='full' OR EXISTS (
    SELECT FROM orth_catalog.udi_production_delta d
    WHERE (d.release_id,d.record_key,d.part,d.ordinal) = (l.id,r.record_key,r.part,r.ordinal)
))
AND NOT EXISTS (
    SELECT FROM lineage newer JOIN orth_catalog.udi_production_delta d ON d.release_id=newer.id
    WHERE newer.depth < l.depth AND d.record_key=r.record_key
);

CREATE OR REPLACE FUNCTION orth_catalog.udi_production_lookup(identifier text)
RETURNS TABLE (record_key text, system_id text, business jsonb, correction_order int, reported_insurance text, matched_kind text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $$
    SELECT u.device_key, u.system_id, u.business, u.correction_order, u.reported_insurance,
        CASE WHEN u.di=identifier THEN 'device' ELSE 'package' END
    FROM orth_catalog.udi_production_current_v1 u WHERE u.di=identifier
    UNION ALL
    SELECT u.device_key, u.system_id, u.business, u.correction_order, u.reported_insurance, 'package'
    FROM orth_catalog.udi_production_current_v1 u
    WHERE cardinality(u.package_dis)>0 AND u.package_dis @> ARRAY[identifier] AND u.di<>identifier
$$;

-- The submitted original and its 048 history stay accessible after cutover.
-- A shard review can no longer modify the official ZIP projection.
ALTER FUNCTION orth_catalog.review_identifier_stream(text,text,text) RENAME TO review_identifier_stream_before_source;
REVOKE EXECUTE ON FUNCTION orth_catalog.review_identifier_stream_before_source(text,text,text) FROM orth_publisher;
CREATE FUNCTION orth_catalog.review_identifier_stream(target text, operator_name text, note text)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('orthdatabase.udi-source.production', 0));
    IF EXISTS (SELECT FROM orth_catalog.udi_production_head)
        AND EXISTS (SELECT FROM orth_governance.identifier_stream_batch
            WHERE batch_id=target AND kind IN ('full','incremental') AND reviewed_at IS NULL) THEN
        RETURN false;
    END IF;
    RETURN orth_catalog.review_identifier_stream_before_source(target, operator_name, note);
END
$$;

CREATE VIEW orth_catalog.udi_effective_v1 AS
SELECT u.system_id, u.alias_id, u.device_key, u.di, u.package_dis, u.business, u.release_id, true AS streamed,
    u.correction_order, u.codes
FROM orth_catalog.udi_production_current_v1 u
UNION ALL
SELECT u.system_id, orth_catalog.udi_issuer_di_id(u.business->>'issuer',u.di), u.device_key,
    u.di, u.package_dis, u.business, NULL::uuid, true, (u.business->>'correction')::int,
    CASE WHEN u.code IS NULL THEN ARRAY[]::text[] ELSE ARRAY[u.code] END
FROM orth_catalog.udi_stream_current u
WHERE NOT EXISTS (SELECT FROM orth_catalog.udi_production_head)
UNION ALL
SELECT u.system_id, u.system_id, coalesce(r.raw->>'deviceRecordKey',u.system_id), u.business->>'di',
    ARRAY(SELECT pack->>'di' FROM jsonb_array_elements(u.business->'packages') pack),
    u.business, NULL::uuid, false, r.correction_order,
    coalesce(orth_catalog.udi_reported_codes(r.raw->>'ybbm'), ARRAY[]::text[])
FROM orth_catalog.udi_publication u
JOIN orth_governance.udi_record r USING (batch_id,ordinal)
WHERE NOT EXISTS (SELECT FROM orth_catalog.udi_production_head)
  AND NOT EXISTS (SELECT FROM orth_catalog.udi_publication newer WHERE newer.system_id=u.system_id
      AND (newer.version_order,newer.correction_order) > (u.version_order,u.correction_order))
  AND NOT EXISTS (SELECT FROM orth_catalog.udi_stream_current s
      WHERE s.di=u.business->>'di' AND s.device_key=r.raw->>'deviceRecordKey');

CREATE INDEX udi_production_legacy_di ON orth_catalog.udi_publication ((business->>'di'));
CREATE INDEX udi_production_legacy_package ON orth_catalog.udi_publication USING gin ((business->'packages'));

REVOKE ALL ON FUNCTION orth_catalog.review_identifier_stream(text,text,text),
    orth_catalog.udi_device_id(text), orth_catalog.udi_issuer_di_id(text,text),
    orth_catalog.udi_reported_codes(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orth_catalog.review_identifier_stream(text,text,text) TO orth_publisher;
GRANT EXECUTE ON FUNCTION orth_catalog.udi_device_id(text), orth_catalog.udi_issuer_di_id(text,text),
    orth_catalog.udi_reported_codes(text) TO orth_application, orth_governance, orth_worker;
GRANT SELECT ON orth_catalog.udi_effective_v1 TO orth_application;

-- An approval attaches to the effective official device and the specific
-- source release. A rollback reads the bindings already approved for its target.
CREATE TABLE orth_governance.udi_production_association_review (
    release_id uuid NOT NULL REFERENCES orth_catalog.udi_production_release(id),
    record_key text NOT NULL,
    matter_id text NOT NULL,
    event_seq bigint NOT NULL REFERENCES orth_governance.code_association_event(seq),
    catalog_revision text NOT NULL,
    association_basis bytea NOT NULL,
    PRIMARY KEY (release_id, matter_id)
);

CREATE FUNCTION orth_governance.bind_udi_production_review(target_release uuid, previous_release uuid, target_matter text)
RETURNS void LANGUAGE sql SET search_path TO pg_catalog, pg_temp AS $$
    INSERT INTO orth_governance.udi_production_association_review
        (release_id, record_key, matter_id, event_seq, catalog_revision, association_basis)
    SELECT target_release, u.device_key, detail.matter_id,
        coalesce(prior.event_seq, detail.event_seq), concat_ws(':', c.version,c.intake_id), u.association_basis
    FROM orth_governance.udi_source_reviewed_detail_v1 detail
    JOIN orth_governance.association_catalog_v1 c USING (namespace,value)
    CROSS JOIN LATERAL (
        SELECT hit.record_key, hit.system_id FROM orth_catalog.udi_production_lookup(detail.di) hit
        WHERE hit.matched_kind='device' AND hit.record_key=detail.raw->>'deviceRecordKey'
    ) point
    JOIN orth_catalog.udi_production_current_v1 u ON (u.system_id,u.release_id)=(point.system_id,target_release)
    LEFT JOIN orth_governance.udi_production_association_review prior
        ON (prior.release_id,prior.record_key,prior.matter_id,prior.catalog_revision) =
           (previous_release,u.device_key,detail.matter_id,concat_ws(':',c.version,c.intake_id))
    WHERE (target_matter IS NULL OR detail.matter_id=target_matter)
      AND (SELECT count(*) FROM orth_catalog.udi_production_lookup(detail.di))=1
      AND (prior.event_seq IS NOT NULL AND prior.association_basis=u.association_basis OR
        ((u.version_order,u.correction_order)=(detail.version_order,detail.correction_order)
         AND detail.matter_revision = md5(jsonb_build_array(c.id,concat_ws(':',c.version,c.intake_id),(
             SELECT max(event.seq) FROM orth_governance.code_association_event event
             WHERE event.matter_id=detail.matter_id AND event.seq<detail.event_seq AND event.action<>'blocked'
         ))::text)
         AND (c.intake_id IS NULL OR c.intake_sha=c.evidence->>'sha256')
         AND orth_governance.udi_source_association_basis(
                jsonb_build_object('ybbm',u.reported_insurance,'tsrq',u.business->>'retirement_date'),u.business
             ) = orth_governance.udi_source_association_basis(detail.raw,detail.business)
         AND EXISTS (
            SELECT FROM orth_governance.association_di_proof_v1 proof
            WHERE proof.id=c.id AND proof.di=detail.di
              AND proof.packaging->>'description'='最小销售单元'
              AND proof.packaging->>'quantity'=u.business->>'package_quantity'
              AND proof.evidence @> jsonb_build_array(jsonb_build_object('url',detail.business#>>'{source,url}'))
         )
         AND cardinality(c.codes)>0 AND u.codes <@ c.codes))
    ON CONFLICT (release_id,matter_id) DO UPDATE
    SET event_seq=EXCLUDED.event_seq, catalog_revision=EXCLUDED.catalog_revision, association_basis=EXCLUDED.association_basis
    WHERE EXCLUDED.event_seq>udi_production_association_review.event_seq
$$;

CREATE OR REPLACE FUNCTION orth_catalog.apply_udi_source_association_transition(change jsonb)
RETURNS void LANGUAGE plpgsql SET search_path TO pg_catalog, pg_temp AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('code-association:decision', 0));
    IF change->>'action'='publish' THEN
        PERFORM orth_governance.bind_udi_production_review(
            (change->>'to_release_id')::uuid,(change->>'from_release_id')::uuid,NULL);
    END IF;
END
$$;

CREATE OR REPLACE FUNCTION orth_governance.review_current_udi_source_association() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $$
BEGIN
    PERFORM orth_governance.bind_udi_source_review(h.release_id,NULL,NEW.matter_id)
    FROM orth_catalog.udi_source_head h;
    PERFORM orth_governance.bind_udi_production_review(h.release_id,NULL,NEW.matter_id)
    FROM orth_catalog.udi_production_head h;
    RETURN NEW;
END
$$;

CREATE VIEW orth_catalog.udi_production_associations_v1 AS
SELECT h.scope,h.release_id,r.record_key,a.di,c.namespace,c.value,
    c.codes AS nhsa_27,c.snapshot->'component' AS component,a.udi_id
FROM orth_catalog.udi_production_head h
JOIN orth_governance.udi_production_association_review r USING (release_id)
JOIN orth_catalog.code_association a USING (matter_id)
JOIN orth_governance.association_catalog_v1 c
  ON (c.namespace,c.value)=(a.namespace,a.value) AND concat_ws(':',c.version,c.intake_id)=r.catalog_revision
WHERE NOT EXISTS (
    SELECT FROM orth_governance.code_association_event e
    WHERE e.matter_id=r.matter_id AND e.action='revoke' AND e.seq>r.event_seq
);

ALTER VIEW orth_catalog.udi_source_associations_v1 RENAME TO udi_sample_associations_v1;
REVOKE SELECT ON orth_catalog.udi_sample_associations_v1 FROM orth_application;
CREATE VIEW orth_catalog.udi_source_associations_v1 AS
    SELECT * FROM orth_catalog.udi_sample_associations_v1
    UNION ALL
    SELECT scope,release_id,record_key,di,namespace,value,nhsa_27,component
    FROM orth_catalog.udi_production_associations_v1;
GRANT SELECT ON orth_catalog.udi_source_associations_v1 TO orth_application;

CREATE OR REPLACE VIEW orth_catalog.code_association_v1 AS
SELECT a.namespace,a.value,a.udi_id,a.business
FROM orth_catalog.code_association a
JOIN orth_catalog.catalog_fact f ON (f.kind,f.namespace,f.value)=('product_spec',a.namespace,a.value)
WHERE NOT EXISTS (SELECT FROM orth_catalog.udi_production_head)
UNION ALL
SELECT a.namespace,a.value,a.udi_id,u.business
FROM orth_catalog.udi_production_associations_v1 a
JOIN LATERAL orth_catalog.udi_production_lookup(a.di) u ON u.record_key=a.record_key AND u.matched_kind='device';

ALTER VIEW orth_governance.udi_source_association_status_v1 RENAME TO udi_sample_association_status_v1;
REVOKE SELECT ON orth_governance.udi_sample_association_status_v1 FROM orth_governance;
CREATE VIEW orth_governance.udi_source_association_status_v1 AS
SELECT * FROM orth_governance.udi_sample_association_status_v1
UNION ALL
SELECT detail.matter_id,h.scope,h.release_id,detail.raw->>'deviceRecordKey',u.business->'source',
    CASE WHEN u.batch_id IS NOT NULL THEN concat_ws('.',u.batch_id::text,u.part,u.ordinal) END,
    CASE WHEN published.record_key IS NULL THEN 'pending' ELSE 'published' END,
    (SELECT jsonb_agg(jsonb_build_object('record_key',hit.record_key,'matched_kind',hit.matched_kind,
        'record_id',concat_ws('.',location.batch_id::text,location.part,location.ordinal),
        'source',hit.business->'source') ORDER BY hit.record_key)
     FROM orth_catalog.udi_production_lookup(detail.di) hit
     JOIN orth_catalog.udi_production_current_v1 location ON location.system_id=hit.system_id)
FROM orth_governance.udi_source_reviewed_detail_v1 detail
CROSS JOIN orth_catalog.udi_production_head h
LEFT JOIN orth_catalog.udi_production_current_v1 u
    ON u.di=detail.di AND u.device_key=detail.raw->>'deviceRecordKey'
LEFT JOIN orth_catalog.udi_production_associations_v1 published
    ON published.release_id=h.release_id AND (published.namespace,published.value)=(detail.namespace,detail.value);
GRANT SELECT ON orth_governance.udi_source_association_status_v1 TO orth_governance;
GRANT EXECUTE ON FUNCTION orth_catalog.udi_production_lookup(text) TO orth_governance;
REVOKE ALL ON FUNCTION orth_governance.bind_udi_production_review(uuid,uuid,text) FROM PUBLIC;

-- An already reviewed source may predate the migration.
SELECT orth_governance.bind_udi_production_review(h.release_id,NULL,NULL)
FROM orth_catalog.udi_production_head h;

-- Reevaluate independent 27-digit observations against the effective device.
CREATE OR REPLACE VIEW orth_governance.identifier_stream_match_v1 AS
SELECT n.batch_id, n.ordinal, n.code, n.di, u.system_id, u.device_key,
       legacy.batch_id AS udi_batch_id, legacy.ordinal AS udi_ordinal,
       CASE WHEN n.issue IS NOT NULL THEN n.issue
            WHEN n.di IS NULL THEN '原文未列明确的 UDI-DI'
            WHEN u.di IS NULL THEN '未找到获准发布的最小销售单元 DI'
            WHEN EXISTS (SELECT FROM orth_catalog.udi_effective_v1 peer
                         WHERE peer.di = n.di AND peer.device_key <> u.device_key)
              THEN '主 DI 对应多个设备键'
            WHEN EXISTS (SELECT FROM orth_catalog.udi_effective_v1 peer
                         WHERE peer.package_dis @> ARRAY[n.di] AND peer.device_key <> u.device_key)
              THEN '同一 DI 亦列为其他设备的上级包装'
            WHEN NOT COALESCE(u.codes @> ARRAY[n.code], false) THEN '药监 XML 及医保来源未披露同一 27 位码'
            WHEN NULLIF(n.business->>'company', '') IS DISTINCT FROM u.business->>'registrant'
              OR NOT COALESCE((u.business->'registrations') ? NULLIF(n.business->>'registration', ''), false)
              OR NULLIF(n.business->>'model_specification', '') IS NULL
              OR NULLIF(n.business->>'model_specification', '') IS DISTINCT FROM u.business->>'model_specification'
              THEN '缺少同注册人、同证号及完整同品规的原始证据'
            WHEN n.business->>'package_scope' IS DISTINCT FROM '最小销售单元'
              OR n.business->>'package_quantity' IS NULL
              OR n.business->>'package_quantity' IS DISTINCT FROM u.business->>'package_quantity'
              THEN '缺少一致的最小销售单元包装及数量证据'
            WHEN EXISTS (
              SELECT FROM orth_governance.identifier_stream_record other
              JOIN orth_governance.identifier_stream_batch approved USING (batch_id)
              WHERE (other.code = n.code OR other.di = n.di) AND approved.kind = 'observation' AND approved.reviewed_at IS NOT NULL
                AND other.issue IS NULL AND
                (other.di <> n.di OR other.code <> n.code
                 OR (NULLIF(other.business->>'company', '') IS NOT NULL AND other.business->>'company' <> n.business->>'company')
                 OR (NULLIF(other.business->>'registration', '') IS NOT NULL
                     AND NOT (u.business->'registrations') ? (other.business->>'registration'))
                 OR (NULLIF(other.business->>'model_specification', '') IS NOT NULL
                     AND other.business->>'model_specification' <> n.business->>'model_specification')
                 OR (NULLIF(other.business->>'package_scope', '') IS NOT NULL
                     AND other.business->>'package_scope' <> n.business->>'package_scope')
                 OR (other.business->>'package_quantity' IS NOT NULL
                     AND other.business->>'package_quantity' <> n.business->>'package_quantity'))
            ) THEN '已确认的其他来源存在品规、DI 或包装差异'
       END AS review_reason,
       b.reviewed_at
FROM orth_governance.identifier_stream_record n
JOIN orth_governance.identifier_stream_batch b USING (batch_id)
LEFT JOIN LATERAL (
    SELECT * FROM orth_catalog.udi_effective_v1 WHERE di=n.di AND streamed ORDER BY device_key LIMIT 1
) u ON true
LEFT JOIN orth_catalog.udi_stream_current legacy ON legacy.system_id=u.system_id AND u.release_id IS NULL
WHERE b.kind = 'observation';

CREATE FUNCTION orth_catalog.udi_effective_nhsa(identifier text)
RETURNS TABLE (code text, business jsonb, reviewed_at timestamptz, batch_id text, ordinal int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $$
    SELECT u.code, u.business, u.reviewed_at, u.batch_id, u.ordinal
    FROM orth_catalog.udi_nhsa_observation_v1 u
    WHERE u.code=identifier AND NOT EXISTS (SELECT FROM orth_catalog.udi_production_head)
    UNION ALL
    SELECT identifier, jsonb_build_object(
        'code',identifier,'classification_code',left(identifier,20),'aggregate_code',left(identifier,20),
        'category_code',left(identifier,7),'classification','','insurance_name','',
        'product_name',u.business->>'product_name','company',u.business->>'registrant',
        'registration',coalesce(u.business->>'registration',''),'model','',
        'specification',coalesce(u.business->>'model_specification',''),
        'release_version',b.release_date::text,'scope','药监 UDI ZIP 中的医保编码填报',
        'source',u.business->'source','status','observed'),
        pub.operated_at,u.batch_id::text,u.ordinal
    FROM orth_catalog.udi_production_current_v1 u
    JOIN orth_governance.udi_archive_batch b ON b.id=u.batch_id
    CROSS JOIN LATERAL (
        SELECT t.operated_at FROM orth_governance.udi_production_transition t
        WHERE t.to_release=u.release_id ORDER BY t.id DESC LIMIT 1
    ) pub
    WHERE u.reported_insurance <> '' AND u.codes @> ARRAY[identifier]
$$;
REVOKE ALL ON FUNCTION orth_catalog.udi_effective_nhsa(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orth_catalog.udi_effective_nhsa(text) TO orth_application;

CREATE FUNCTION orth_catalog.udi_source_needs_association_review(target text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $$
    SELECT EXISTS (
        SELECT FROM orth_governance.udi_production_association_review review
        JOIN orth_catalog.code_association active USING (matter_id)
        WHERE review.record_key=target
    )
$$;
CREATE INDEX udi_production_review_record_key ON orth_governance.udi_production_association_review (record_key);
REVOKE ALL ON FUNCTION orth_catalog.udi_source_needs_association_review(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orth_catalog.udi_source_needs_association_review(text) TO orth_application;
