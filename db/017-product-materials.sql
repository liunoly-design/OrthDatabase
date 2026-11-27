CREATE INDEX dossier_association_history
    ON orth_governance.code_association_event (candidate_id, seq DESC) WHERE action = 'publish';

-- The released link history makes a dossier revision non-reusable after revocation.
CREATE VIEW orth_catalog.dossier_target_v1 AS
SELECT f.kind, f.namespace, f.value,
       'hc_' || md5(jsonb_build_array(f.kind, f.namespace, f.value)::text) AS system_id,
       md5(jsonb_build_array(f.review_id, history.seq)::text) AS revision,
       f.snapshot->>'name' AS name, f.snapshot->>'model' AS model, f.snapshot->>'specification' AS specification
FROM orth_catalog.catalog_fact f
JOIN orth_governance.catalog_review r ON r.review_id = f.review_id AND r.published_at IS NOT NULL
LEFT JOIN LATERAL (
    SELECT seq FROM orth_governance.code_association_event
    WHERE matter_id = 'hc_' || md5(jsonb_build_array(f.kind, f.namespace, f.value)::text)
      AND action IN ('publish','revoke') ORDER BY seq DESC LIMIT 1
) history ON f.kind = 'product_spec'
UNION ALL
SELECT 'udi', 'nmpa', u.system_id, u.system_id,
       md5(jsonb_build_array(u.version_order, u.correction_order, history.seq)::text),
       u.business->>'product_name', NULL, u.business->>'model_specification'
FROM (
    SELECT DISTINCT ON (system_id) system_id, business, version_order, correction_order
    FROM orth_catalog.udi_publication ORDER BY system_id, version_order DESC, correction_order DESC
) u
LEFT JOIN LATERAL (
    SELECT seq FROM orth_governance.code_association_event
    WHERE candidate_id = u.system_id AND action = 'publish' ORDER BY seq DESC LIMIT 1
) history ON true
WHERE NOT EXISTS (SELECT 1 FROM orth_catalog.code_association_v1 a WHERE a.udi_id = u.system_id);

CREATE TABLE orth_governance.dossier_submission (
    id uuid PRIMARY KEY,
    object_kind text NOT NULL CHECK (object_kind IN ('system','component','product_spec','udi')),
    namespace text NOT NULL,
    value text NOT NULL,
    target_revision text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('instructions','manual','certificate-photo','registration','enterprise','hospital')),
    slot text NOT NULL,
    business jsonb NOT NULL CHECK (jsonb_typeof(business) = 'object'
        AND NOT jsonb_path_exists(business, 'strict $.* ? (@.type() != "string" && @.type() != "null")')),
    evidence jsonb,
    public_source jsonb CHECK (public_source IS NULL OR (
        kind IN ('registration','enterprise','hospital') AND jsonb_typeof(public_source) = 'object'
        AND public_source->>'url' ~ '^https://' AND jsonb_typeof(public_source->'title') = 'string'
        AND NULLIF(public_source->>'title','') IS NOT NULL
    )),
    mime text CHECK (mime IN ('application/pdf','image/png','image/jpeg','image/webp')),
    content bytea CHECK (octet_length(content) BETWEEN 1 AND 8388608),
    previous_id uuid REFERENCES orth_governance.dossier_submission,
    status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','rejected','superseded')),
    submitted_by text NOT NULL,
    submitted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    reviewed_by text,
    reviewed_at timestamptz,
    review_note text,
    CHECK ((kind IN ('instructions','manual','certificate-photo')) = (content IS NOT NULL)),
    CHECK ((mime IS NULL) = (content IS NULL)),
    CHECK (content IS NULL OR (
        length(business->>'name') BETWEEN 1 AND 180 AND business->>'name' !~ '[[:cntrl:]/]'
        AND strpos(business->>'name', chr(92)) = 0 AND length(business->>'version') BETWEEN 1 AND 100
    ) IS TRUE),
    CHECK (kind <> 'certificate-photo' OR mime LIKE 'image/%'),
    CHECK ((status = 'draft') = (reviewed_at IS NULL)),
    CHECK (kind NOT IN ('registration','enterprise','hospital') OR (
        jsonb_typeof(evidence) = 'object' AND evidence->>'url' ~ '^https?://'
        AND jsonb_typeof(evidence->'reference') = 'string' AND NULLIF(btrim(evidence->>'reference'),'') IS NOT NULL
        AND jsonb_typeof(evidence->'scope') = 'string' AND NULLIF(btrim(evidence->>'scope'),'') IS NOT NULL
    ) IS TRUE),
    CHECK ((CASE kind
        WHEN 'registration' THEN length(business->>'number') BETWEEN 1 AND 100
            AND length(business->>'product_name') BETWEEN 1 AND 180
            AND length(business->>'version') BETWEEN 1 AND 100 AND business->>'status' IN ('current','historical')
        WHEN 'enterprise' THEN length(business->>'name') BETWEEN 1 AND 180
            AND business->>'role' IN ('申报企业','医疗器械注册人','医保耗材企业','生产企业')
        WHEN 'hospital' THEN length(business->>'name') BETWEEN 1 AND 180
            AND business->>'event' IN ('purchase','execution')
            AND CASE WHEN business->>'date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
                THEN to_char((business->>'date')::date, 'YYYY-MM-DD') = business->>'date' ELSE false END
            AND CASE business->>'amount_kind'
                WHEN 'unit' THEN business->>'amount' ~ '^[0-9]{1,16}([.][0-9]{1,2})?$'
                    AND length(business->>'unit') BETWEEN 1 AND 40
                WHEN 'package' THEN business->>'amount' ~ '^[0-9]{1,16}([.][0-9]{1,2})?$' AND business->>'unit' IS NULL
                ELSE business->>'amount_kind' IS NULL AND business->>'amount' IS NULL AND business->>'unit' IS NULL END
            AND evidence->>'hospital' = business->>'name'
            AND NULLIF(btrim(evidence->>'record_reference'),'') IS NOT NULL
            AND evidence->>'object_key' IN (
                CASE WHEN object_kind = 'udi' THEN value ELSE
                    'hc_' || md5(jsonb_build_array(object_kind,namespace,value)::text) END,
                concat_ws('/',object_kind,namespace,value)
            )
        WHEN 'certificate-photo' THEN business->>'certificate_id' ~ '^[0-9a-f-]{36}$'
            AND length(business->>'certificate_number') BETWEEN 1 AND 100
            AND length(business->>'certificate_version') BETWEEN 1 AND 100
        ELSE true END) IS TRUE)
);
CREATE INDEX dossier_submissions_by_object
    ON orth_governance.dossier_submission (object_kind, namespace, value, submitted_at DESC, id DESC);
CREATE UNIQUE INDEX dossier_published_slot
    ON orth_governance.dossier_submission (object_kind, namespace, value, target_revision, kind, slot)
    WHERE status = 'published';

-- Only the current object and approved slots enter the customer projection. A photo
-- also needs its exact approved certificate number and version to remain applicable.
CREATE VIEW orth_catalog.dossier_v1 AS
SELECT d.id, d.object_kind, d.namespace, d.value, d.kind, (
    SELECT jsonb_object_agg(field.key, field.value) FROM jsonb_each(d.business) field
    WHERE jsonb_typeof(field.value) IN ('string','null')
      AND field.key = ANY(CASE d.kind
        WHEN 'registration' THEN ARRAY['number','product_name','registrant','version','status','valid_from','valid_to']
        WHEN 'enterprise' THEN ARRAY['name','role']
        WHEN 'hospital' THEN ARRAY['name','subject_code','event','date','amount','amount_kind','unit']
        ELSE ARRAY['name','version','certificate_number','certificate_version'] END)
) AS business,
CASE WHEN d.public_source IS NOT NULL THEN
    jsonb_build_object('url', d.public_source->>'url', 'title', d.public_source->>'title', 'location', '')
END AS source
FROM orth_governance.dossier_submission d
JOIN orth_catalog.dossier_target_v1 t
  ON (t.kind,t.namespace,t.value,t.revision) = (d.object_kind,d.namespace,d.value,d.target_revision)
WHERE d.status = 'published'
  AND (d.kind <> 'certificate-photo' OR EXISTS (
    SELECT 1 FROM orth_governance.dossier_submission c
    WHERE (c.object_kind,c.namespace,c.value,c.target_revision,c.kind,c.slot) =
      (d.object_kind,d.namespace,d.value,d.target_revision,'registration',d.business->>'certificate_number')
      AND c.status = 'published' AND c.business->>'version' = d.business->>'certificate_version'
      AND c.id::text = d.business->>'certificate_id'
  ));

CREATE FUNCTION orth_catalog.decide_dossier(target_id uuid, decision text, operator_name text, note text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $$
DECLARE
    draft orth_governance.dossier_submission%ROWTYPE;
    current_id uuid;
BEGIN
    IF decision IS NULL OR decision NOT IN ('publish','reject') OR NULLIF(btrim(note), '') IS NULL
       OR NULLIF(btrim(operator_name), '') IS NULL THEN RETURN 'invalid'; END IF;
    SELECT * INTO draft FROM orth_governance.dossier_submission WHERE id = target_id;
    IF NOT FOUND THEN RETURN 'missing'; END IF;
    -- Take the object lock before any row lock. A replacement may update the
    -- currently published slot while another operator is retrying its decision.
    PERFORM pg_advisory_xact_lock(hashtextextended(
        jsonb_build_array(draft.object_kind,draft.namespace,draft.value)::text, 17));
    SELECT * INTO draft FROM orth_governance.dossier_submission WHERE id = target_id FOR UPDATE;
    IF decision = 'reject' THEN
        IF draft.status = 'rejected' THEN RETURN 'rejected'; END IF;
        IF draft.status <> 'draft' THEN RETURN 'state'; END IF;
    ELSE
        -- Code association takes its global lock before the object/UDI source lock.
        IF draft.object_kind IN ('product_spec','udi') THEN
            PERFORM pg_advisory_xact_lock(hashtextextended('code-association:decision', 0));
        END IF;
        IF draft.object_kind = 'udi' THEN
            PERFORM pg_advisory_xact_lock(hashtextextended(draft.value, 0));
        ELSE
            PERFORM 1 FROM orth_catalog.catalog_fact
              WHERE (kind,namespace,value) = (draft.object_kind,draft.namespace,draft.value) FOR SHARE;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM orth_catalog.dossier_target_v1
            WHERE (kind,namespace,value,revision) = (draft.object_kind,draft.namespace,draft.value,draft.target_revision))
            THEN RETURN 'target_changed'; END IF;
        IF draft.kind = 'certificate-photo' AND NOT EXISTS (
            SELECT 1 FROM orth_catalog.dossier_v1 c
             WHERE (c.object_kind,c.namespace,c.value,c.kind) = (draft.object_kind,draft.namespace,draft.value,'registration')
               AND c.business->>'number' = draft.business->>'certificate_number'
               AND c.business->>'version' = draft.business->>'certificate_version'
               AND c.id::text = draft.business->>'certificate_id'
        ) THEN RETURN 'certificate_changed'; END IF;
        IF draft.status = 'published' THEN RETURN 'published'; END IF;
        IF draft.status <> 'draft' THEN RETURN 'state'; END IF;
        SELECT id INTO current_id FROM orth_governance.dossier_submission
          WHERE (object_kind,namespace,value,target_revision,kind,slot) =
            (draft.object_kind,draft.namespace,draft.value,draft.target_revision,draft.kind,draft.slot)
            AND status = 'published';
        IF current_id IS DISTINCT FROM draft.previous_id THEN RETURN 'slot_changed'; END IF;
        IF draft.kind IN ('instructions','manual','certificate-photo') AND EXISTS (
            SELECT 1 FROM orth_governance.dossier_submission seen
            WHERE (seen.object_kind,seen.namespace,seen.value,seen.target_revision,seen.kind,seen.slot) =
              (draft.object_kind,draft.namespace,draft.value,draft.target_revision,draft.kind,draft.slot)
              AND seen.status IN ('published','superseded')
              AND seen.business->>'version' = draft.business->>'version'
              AND seen.business->>'certificate_id' IS NOT DISTINCT FROM draft.business->>'certificate_id'
        ) THEN RETURN 'version_used'; END IF;
        UPDATE orth_governance.dossier_submission SET status = 'superseded' WHERE id = current_id;
    END IF;
    UPDATE orth_governance.dossier_submission
       SET status = CASE decision WHEN 'publish' THEN 'published' ELSE 'rejected' END,
           reviewed_by = operator_name, reviewed_at = clock_timestamp(), review_note = note
       WHERE id = target_id RETURNING status INTO draft.status;
    RETURN draft.status;
END
$$;

CREATE FUNCTION orth_catalog.dossier_file(file_id uuid, target_kind text, target_namespace text, target_value text)
RETURNS TABLE(name text, mime text, content bytea)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $$
    SELECT visible.business->>'name', file.mime, file.content
    FROM orth_catalog.dossier_v1 visible
    JOIN orth_governance.dossier_submission file ON file.id = visible.id
    WHERE (visible.id,visible.object_kind,visible.namespace,visible.value) =
      (file_id,target_kind,target_namespace,target_value)
      AND file.content IS NOT NULL
$$;

REVOKE ALL ON orth_catalog.dossier_target_v1, orth_catalog.dossier_v1, orth_governance.dossier_submission FROM PUBLIC;
REVOKE ALL ON FUNCTION orth_catalog.decide_dossier(uuid,text,text,text), orth_catalog.dossier_file(uuid,text,text,text) FROM PUBLIC;
GRANT SELECT ON orth_catalog.dossier_target_v1, orth_governance.dossier_submission TO orth_governance;
GRANT INSERT (id,object_kind,namespace,value,target_revision,kind,slot,business,evidence,public_source,mime,content,previous_id,submitted_by)
    ON orth_governance.dossier_submission TO orth_governance;
GRANT SELECT ON orth_catalog.dossier_v1 TO orth_application, orth_governance;
GRANT EXECUTE ON FUNCTION orth_catalog.decide_dossier(uuid,text,text,text) TO orth_publisher;
GRANT EXECUTE ON FUNCTION orth_catalog.dossier_file(uuid,text,text,text) TO orth_application;
