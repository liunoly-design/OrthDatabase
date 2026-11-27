-- Store queryable fields from the #28 mapping without changing the original cells.
ALTER TABLE orth_governance.nhsa_record ADD COLUMN association_fields jsonb NOT NULL DEFAULT '{}';

UPDATE orth_governance.nhsa_record AS r
SET association_fields = COALESCE((
    SELECT jsonb_object_agg(column_info->>'target', btrim(r.raw->>(seq::integer - 1)))
    FROM jsonb_array_elements(b.columns) WITH ORDINALITY AS cols(column_info, seq)
    WHERE column_info->>'target' IN
      ('source_di', 'model', 'specification', 'registration_number', 'characteristic', 'source_component',
       'udi_detail_url', 'package_scope', 'package_quantity')
      AND NOT column_info ? 'issue' AND btrim(r.raw->>(seq::integer - 1)) ~ '^[^=[:space:]]'
), '{}')
FROM orth_governance.nhsa_batch AS b WHERE b.id = r.batch_id AND b.kind = 'history';

CREATE INDEX nhsa_association_di ON orth_governance.nhsa_record ((association_fields->>'source_di'))
  WHERE association_fields ? 'source_di';

CREATE FUNCTION orth_governance.association_normalize(value text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE
RETURN regexp_replace(lower(normalize(value, NFKC)), '[[:space:],，]+', '', 'g');

-- An anchor is a published specification with its direct workbook evidence, or a
-- separately imported original row. A system/component reference cannot prove a specification.
CREATE VIEW orth_governance.association_catalog_v1 AS
SELECT 'hc_' || md5(jsonb_build_array('product_spec', s.namespace, s.value)::text) AS id,
       s.namespace, s.value, s.review_id AS version, s.snapshot,
       s.snapshot->>'name' AS name, s.snapshot->>'model' AS model, s.snapshot->>'specification' AS specification,
       s.snapshot#>>'{component,value}' AS component,
       COALESCE(s.snapshot#>>'{status,kind}', 'unknown') AS scope_status,
       s.snapshot->'evidence' AS evidence, identity.enterprise AS registrant,
       intake.id AS intake_id, intake.sha256 AS intake_sha,
       ARRAY(SELECT DISTINCT item->>'value' FROM jsonb_array_elements(s.snapshot->'identifiers') AS items(item)
             WHERE item->>'scheme' = 'nhsa_27' AND item->>'via_component' IS NULL
               AND item->>'value' ~ '^C[A-Z0-9]{26}$' AND EXISTS (
                 SELECT 1 FROM jsonb_array_elements(item->'evidence') ref
                 WHERE (ref->>'url',ref->>'sha256',ref->>'sheet_name',ref->>'row_number') =
                   (s.snapshot#>>'{evidence,url}',s.snapshot#>>'{evidence,sha256}',
                    s.snapshot#>>'{evidence,sheet_name}',s.snapshot#>>'{evidence,row_number}')
               ) ORDER BY 1) AS codes
FROM orth_catalog.catalog_fact s
LEFT JOIN orth_catalog.catalog_web_identity_v1 identity
  ON (identity.kind, identity.namespace, identity.value, identity.enterprise_role) =
     ('product_spec', s.namespace, s.value, '医疗器械注册人')
LEFT JOIN LATERAL (
    SELECT b.id,b.sha256 FROM orth_governance.nhsa_batch b
    WHERE b.kind='history' AND b.status='confirmed' AND (b.original_url=s.snapshot#>>'{evidence,url}'
      OR b.notice_url IN (
        SELECT prior.notice_url FROM orth_governance.nhsa_batch prior
        WHERE prior.kind='history' AND prior.original_url=s.snapshot#>>'{evidence,url}' AND prior.status='confirmed'
      ))
    ORDER BY b.version DESC, b.confirmation_order DESC LIMIT 1
) intake ON true
WHERE s.kind = 'product_spec';

CREATE VIEW orth_governance.association_catalog_di_v1 AS
SELECT c.id, item->>'value' AS di, item->'evidence' AS evidence, item->'packaging' AS packaging
FROM orth_governance.association_catalog_v1 c
CROSS JOIN LATERAL jsonb_array_elements(c.snapshot->'identifiers') AS identifiers(item)
WHERE cardinality(c.codes) > 0 AND item->>'scheme' = 'udi_di'
  AND item->>'via_component' IS NULL AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(item->'evidence') ref
    WHERE (ref->>'url',ref->>'sha256',ref->>'sheet_name',ref->>'row_number') =
      (c.evidence->>'url',c.evidence->>'sha256',c.evidence->>'sheet_name',c.evidence->>'row_number')
  );

CREATE VIEW orth_governance.association_history_v1 AS
SELECT 'raw_' || md5(jsonb_build_array(b.notice_url,
         COALESCE(r.association_fields->>'source_component',''), r.code,
         COALESCE(r.location->>'sheet',''), r.location->>'row')::text) AS id,
       r.batch_id::text || '.' || r.ordinal AS record_id, r.name, r.code, r.alternate_code, r.company,
       r.association_fields AS fields, r.product_evidence AS product, r.status, r.issues,
       b.version, b.original_url, b.title, b.sha256,
       r.location, b.confirmation_order
FROM (SELECT DISTINCT ON (notice_url) *
      FROM orth_governance.nhsa_batch WHERE kind = 'history' AND status = 'confirmed'
      ORDER BY notice_url, version DESC, confirmation_order DESC) b
JOIN orth_governance.nhsa_record r ON r.batch_id = b.id
WHERE r.code IS NOT NULL;

-- When a published workbook row itself supplies the registry locator and
-- packaging range, the normal NHSA intake can surface that explicit evidence.
CREATE VIEW orth_governance.association_di_proof_v1 AS
SELECT id,di,evidence,packaging FROM orth_governance.association_catalog_di_v1
UNION
SELECT c.id,h.fields->>'source_di',
       jsonb_build_array(c.evidence, jsonb_build_object('url',h.fields->>'udi_detail_url',
          'title','原始行登记的药监公示详情', 'section','品规原表 · 产品标识与包装')),
       jsonb_build_object('description',h.fields->>'package_scope','quantity',(h.fields->>'package_quantity')::integer)
FROM orth_governance.association_history_v1 h
JOIN orth_governance.association_catalog_v1 c
  ON (c.evidence->>'url',c.evidence->>'sha256',c.evidence->>'sheet_name',c.evidence->>'row_number') =
    (h.original_url,h.sha256,h.location->>'sheet',h.location->>'row') AND h.code=ANY(c.codes)
WHERE h.status='unlinked'
  AND h.fields->>'package_scope'='最小销售单元' AND h.fields->>'package_quantity' ~ '^[1-9][0-9]{0,5}$'
  AND h.fields->>'source_di' <> ''
  AND h.fields->>'udi_detail_url' ~ '^https://(udi|udid)[.]nmpa[.]gov[.]cn/showDetailCX[.]html[?]deviceRecordKey=[a-f0-9-]{36}$';

CREATE VIEW orth_governance.association_udi_v1 AS
WITH recorded AS (
    SELECT 'udi_' || md5(jsonb_build_array('nmpa', upper(r.business->>'issuer'), r.business->>'di')::text) AS id,
           r.batch_id::text || '.' || r.ordinal AS record_id, r.business, r.location, b.sha256, b.kind,
           r.issues, r.version_order, r.correction_order, b.registered_at,
           (p.ordinal IS NOT NULL) AS approved
    FROM orth_governance.udi_record r
    JOIN orth_governance.udi_batch b ON b.id = r.batch_id
    LEFT JOIN orth_governance.udi_confirmation p USING (batch_id,ordinal)
    WHERE r.business->>'di' IS NOT NULL AND r.business->>'issuer' IS NOT NULL
)
SELECT DISTINCT ON (id) id, record_id, business, location, sha256, kind, issues, approved,
       md5(jsonb_build_array(record_id, business, approved, sha256)::text) AS revision
FROM recorded
ORDER BY id, version_order DESC NULLS LAST, correction_order DESC NULLS LAST,
         approved DESC, (kind = 'detail') DESC, registered_at DESC, record_id;

-- A DI in a direct source row can find a shared review. The uniqueness of the
-- source scope is checked before publishing and is independent of the ranking.
CREATE VIEW orth_governance.association_route_candidates_v1 AS
WITH udi_codes AS MATERIALIZED (
  SELECT DISTINCT business->>'di' AS di FROM orth_governance.association_udi_v1
), observed AS (
  SELECT a.id, a.di FROM orth_governance.association_di_proof_v1 a JOIN udi_codes u USING (di)
  UNION
  SELECT h.id, u.di FROM orth_governance.association_history_v1 h JOIN udi_codes u ON u.di=h.fields->>'source_di'
  WHERE h.fields ? 'source_di' AND NOT EXISTS (
    SELECT 1 FROM orth_governance.association_catalog_v1 c
    WHERE (c.evidence->>'url',c.evidence->>'sha256',c.evidence->>'sheet_name',c.evidence->>'row_number') =
      (h.original_url,h.sha256,h.location->>'sheet',h.location->>'row') AND h.code = ANY(c.codes)
  )
)
SELECT di,id FROM observed;

CREATE VIEW orth_governance.association_routes_v1 AS
SELECT di, min(id) AS id FROM orth_governance.association_route_candidates_v1 GROUP BY di HAVING count(*) = 1;

CREATE TABLE orth_governance.code_association_event (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  matter_id text NOT NULL,
  revision text NOT NULL,
  action text NOT NULL CHECK (action IN ('publish','reject','close','reopen','revoke','blocked')),
  candidate_id text,
  source_revision text,
  operator_name text NOT NULL CHECK (btrim(operator_name) <> ''),
  note text NOT NULL CHECK (btrim(note) <> ''),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX association_event_matter ON orth_governance.code_association_event (matter_id, seq DESC);

CREATE TABLE orth_catalog.code_association (
  matter_id text PRIMARY KEY,
  namespace text NOT NULL,
  value text NOT NULL,
  udi_id text NOT NULL UNIQUE,
  di text NOT NULL UNIQUE,
  business jsonb NOT NULL,
  event_seq bigint NOT NULL UNIQUE REFERENCES orth_governance.code_association_event(seq),
  UNIQUE (namespace,value)
);

-- The last successful publication pins only the existing reviewed UDI business projection.
CREATE VIEW orth_catalog.code_association_v1 AS
SELECT a.namespace, a.value, a.udi_id, a.business
FROM orth_catalog.code_association a
JOIN orth_catalog.catalog_fact target ON (target.kind,target.namespace,target.value)=('product_spec',a.namespace,a.value);

CREATE VIEW orth_governance.association_matters_v1 AS
WITH catalog AS (
  SELECT id, name, model, specification, array_to_string(codes, ' ') AS code, registrant,
         concat_ws(':', version, intake_id) AS source_revision, true AS nhsa, NULL::text AS record_id
  FROM orth_governance.association_catalog_v1 WHERE cardinality(codes) > 0
), history AS (
  SELECT h.id, h.name, h.fields->>'model' AS model, h.fields->>'specification' AS specification,
         h.code, h.company AS registrant, h.record_id AS source_revision, true AS nhsa, h.record_id
  FROM orth_governance.association_history_v1 h
  WHERE NOT EXISTS (
    SELECT 1 FROM orth_governance.association_catalog_v1 c
    WHERE (c.evidence->>'url',c.evidence->>'sha256',c.evidence->>'sheet_name',c.evidence->>'row_number') =
      (h.original_url,h.sha256,h.location->>'sheet',h.location->>'row') AND h.code = ANY(c.codes)
  )
), paired AS (
  SELECT COALESCE(p.matter_id, r.id, u.id) AS id, u.id AS udi_id, u.business, u.revision, u.record_id
  FROM orth_governance.association_udi_v1 u
  LEFT JOIN orth_catalog.code_association p ON p.udi_id = u.id
  LEFT JOIN orth_governance.association_route_candidates_v1 r ON r.di = u.business->>'di'
), anchors AS (
  SELECT * FROM catalog UNION ALL SELECT * FROM history
  UNION ALL
  SELECT id, business->>'product_name', NULL, business->>'model_specification', NULL,
         business->>'registrant', revision, false, record_id
  FROM paired WHERE id = udi_id
), matter AS (
  SELECT a.*, COALESCE(udis.codes, ARRAY[]::text[]) AS dis,
         COALESCE(udis.ids, ARRAY[]::text[]) AS udi_ids
  FROM anchors a
  LEFT JOIN (
    SELECT id, array_agg(DISTINCT business->>'di' ORDER BY business->>'di') AS codes,
           array_agg(udi_id ORDER BY udi_id) AS ids FROM paired GROUP BY id
  ) udis USING (id)
)
SELECT m.*, md5(jsonb_build_array(m.id,m.source_revision,last.seq)::text) AS revision,
       last.seq, CASE last.action WHEN 'publish' THEN 'published' WHEN 'reject' THEN 'rejected'
           WHEN 'close' THEN 'closed' WHEN 'revoke' THEN 'revoked' ELSE 'pending' END AS status
FROM matter m
LEFT JOIN LATERAL (
  SELECT seq,action FROM orth_governance.code_association_event e
  WHERE e.matter_id = m.id AND e.action <> 'blocked' ORDER BY seq DESC LIMIT 1
) last ON true;

-- Publication eligibility is a separate question from the Agent's score.
CREATE FUNCTION orth_governance.association_eligible(anchor_id text, candidate_id text) RETURNS boolean
LANGUAGE sql STABLE SET search_path TO pg_catalog, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM orth_governance.association_catalog_v1 a
    JOIN orth_governance.association_di_proof_v1 proof ON proof.id = a.id
    JOIN orth_governance.association_routes_v1 route ON (route.id,route.di) = (a.id,proof.di)
    JOIN orth_governance.association_udi_v1 u ON u.id = candidate_id AND u.business->>'di' = proof.di
    WHERE a.id = anchor_id AND (a.intake_id IS NULL OR a.intake_sha = a.evidence->>'sha256')
      AND u.approved AND u.kind = 'detail' AND u.issues = '[]'
      AND (SELECT count(DISTINCT scoped.di) FROM orth_governance.association_di_proof_v1 scoped WHERE scoped.id=a.id)=1
      AND proof.packaging->>'description' = '最小销售单元'
      AND proof.packaging->>'quantity' = u.business->>'package_quantity'
      AND a.registrant = u.business->>'registrant'
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(proof.evidence) ref
        WHERE ref->>'url' IS NULL
      )
      AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(proof.evidence) ref
        WHERE ref->>'url' = u.business#>>'{source,url}'
      )
      AND jsonb_array_length(u.business->'registrations') = 1
      AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(a.snapshot->'identifiers') identifier
        CROSS JOIN LATERAL jsonb_array_elements(identifier->'evidence') ref
        WHERE identifier->>'scheme' = 'registration_number' AND identifier->>'via_component' IS NULL
          AND identifier->>'value' = u.business->>'registration'
          AND (ref->>'url',ref->>'sha256',ref->>'sheet_name',ref->>'row_number') =
            (a.evidence->>'url',a.evidence->>'sha256',a.evidence->>'sheet_name',a.evidence->>'row_number')
      )
      AND a.model <> '' AND a.specification <> ''
      AND orth_governance.association_normalize(u.business->>'model_specification') IN (
          orth_governance.association_normalize(a.model || a.specification),
          orth_governance.association_normalize(a.specification || a.model))
  );
$$;

CREATE FUNCTION orth_catalog.decide_code_association(target_id text, expected_revision text, decision text,
    selected_id text, expected_source text, actor text, reason text)
RETURNS TABLE (status text, error text, event_id bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $$
DECLARE
    m orth_governance.association_matters_v1%ROWTYPE;
    u orth_governance.association_udi_v1%ROWTYPE;
    a orth_governance.association_catalog_v1%ROWTYPE;
    latest orth_governance.code_association_event%ROWTYPE;
    result_seq bigint;
    blocked text;
    result_status text;
BEGIN
    IF decision IS NULL OR decision NOT IN ('publish','reject','close','reopen','revoke')
       OR actor IS NULL OR btrim(actor) = '' OR reason IS NULL OR btrim(reason) = ''
       OR length(reason) > 1000 OR expected_revision IS NULL THEN
      RETURN QUERY SELECT NULL::text, 'invalid'::text, NULL::bigint;
      RETURN;
    END IF;
    -- Source writes and review decisions use the same locks, so a version checked
    -- here cannot be superseded between validation and commit.
    PERFORM pg_advisory_xact_lock(hashtextextended('code-association:decision', 0));
    IF decision = 'publish' THEN
      LOCK TABLE orth_catalog.catalog_fact IN SHARE MODE;
      PERFORM pg_advisory_xact_lock(hashtextextended('nhsa:confirm', 0));
      PERFORM pg_advisory_xact_lock(hashtextextended(selected_id, 0));
      LOCK TABLE orth_governance.udi_record IN SHARE MODE;
    END IF;
    SELECT * INTO m FROM orth_governance.association_matters_v1 WHERE id = target_id;
    IF NOT FOUND THEN
      RETURN QUERY SELECT NULL::text, 'missing'::text, NULL::bigint;
      RETURN;
    END IF;
    IF m.seq IS NOT NULL THEN
      SELECT * INTO latest FROM orth_governance.code_association_event WHERE seq = m.seq;
      IF latest.revision = expected_revision AND latest.action = decision
         AND latest.candidate_id IS NOT DISTINCT FROM selected_id
         AND latest.source_revision IS NOT DISTINCT FROM expected_source THEN
        RETURN QUERY SELECT m.status, NULL::text, latest.seq;
        RETURN;
      END IF;
    END IF;
    IF m.revision <> expected_revision THEN blocked := 'stale';
    ELSIF decision = 'publish' THEN
      SELECT * INTO u FROM orth_governance.association_udi_v1 WHERE id = selected_id;
      SELECT * INTO a FROM orth_governance.association_catalog_v1 WHERE id = target_id;
      IF m.status NOT IN ('pending','published') THEN blocked := 'state';
      ELSIF u.revision IS DISTINCT FROM expected_source THEN blocked := 'stale';
      ELSIF NOT FOUND OR NOT orth_governance.association_eligible(target_id, selected_id) THEN blocked := 'evidence';
      ELSIF m.status = 'published' AND latest.candidate_id = selected_id AND latest.source_revision = expected_source THEN
        RETURN QUERY SELECT m.status, NULL::text, latest.seq;
        RETURN;
      ELSE result_status := 'published';
      END IF;
    ELSIF decision = 'revoke' AND m.status = 'published' THEN result_status := 'revoked';
    ELSIF decision = 'reopen' AND m.status IN ('rejected','closed','revoked') THEN result_status := 'pending';
    ELSIF decision IN ('reject','close') AND m.status = 'pending' THEN
      result_status := CASE decision WHEN 'reject' THEN 'rejected' ELSE 'closed' END;
    ELSE blocked := 'state';
    END IF;
    IF blocked IS NULL THEN
      BEGIN
        INSERT INTO orth_governance.code_association_event(matter_id,revision,action,candidate_id,source_revision,operator_name,note)
        VALUES (target_id,expected_revision,decision,selected_id,expected_source,actor,btrim(reason))
        RETURNING seq INTO result_seq;
        IF decision = 'publish' THEN
          INSERT INTO orth_catalog.code_association(matter_id,namespace,value,udi_id,di,business,event_seq)
          VALUES (target_id,a.namespace,a.value,u.id,u.business->>'di',u.business,result_seq)
          ON CONFLICT (matter_id) DO UPDATE SET udi_id=excluded.udi_id,di=excluded.di,business=excluded.business,event_seq=excluded.event_seq;
        ELSIF decision = 'revoke' THEN
          DELETE FROM orth_catalog.code_association WHERE matter_id = target_id;
        END IF;
      EXCEPTION WHEN unique_violation THEN blocked := 'conflict';
      WHEN OTHERS THEN
        RAISE LOG 'code association write rolled back [%] %', SQLSTATE, SQLERRM;
        blocked := 'write_failed';
      END;
    END IF;
    IF blocked IS NOT NULL THEN
      INSERT INTO orth_governance.code_association_event(matter_id,revision,action,candidate_id,source_revision,operator_name,note)
      VALUES (target_id,expected_revision,'blocked',selected_id,expected_source,actor,blocked);
      RETURN QUERY SELECT m.status, blocked, NULL::bigint;
      RETURN;
    END IF;
    RETURN QUERY SELECT result_status, NULL::text, result_seq;
END
$$;

REVOKE ALL ON FUNCTION orth_governance.association_eligible(text,text),
  orth_catalog.decide_code_association(text,text,text,text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orth_governance.association_eligible(text,text) TO orth_governance;
GRANT EXECUTE ON FUNCTION orth_catalog.decide_code_association(text,text,text,text,text,text,text) TO orth_publisher;
GRANT SELECT ON orth_governance.association_catalog_v1, orth_governance.association_catalog_di_v1,
  orth_governance.association_history_v1, orth_governance.association_udi_v1, orth_governance.association_di_proof_v1,
  orth_governance.association_matters_v1, orth_governance.association_routes_v1, orth_governance.code_association_event TO orth_governance;
GRANT SELECT ON orth_catalog.code_association_v1 TO orth_application;
