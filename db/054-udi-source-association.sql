-- A #30 approval can cover a particular source release and source record. Keep
-- historical bindings so restoring a release cannot borrow a later review.
CREATE TABLE orth_governance.udi_source_association_review (
    release_id uuid NOT NULL,
    record_key text NOT NULL,
    matter_id text NOT NULL,
    event_seq bigint NOT NULL REFERENCES orth_governance.code_association_event(seq),
    catalog_revision text NOT NULL,
    PRIMARY KEY (release_id, matter_id),
    FOREIGN KEY (release_id, record_key) REFERENCES orth_catalog.udi_source_member(release_id, record_key)
);

CREATE FUNCTION orth_governance.udi_source_association_basis(raw jsonb, business jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path TO pg_catalog, pg_temp AS $$
    SELECT jsonb_build_array(business->'di', business->'issuer', business->'registration',
        business->'registrant', business->'registrant_credit_code', business->'model_specification',
        business->'package_quantity', nullif(btrim(raw->>'ybbm'), ''), nullif(btrim(raw->>'tsrq'), ''),
        ARRAY(SELECT item FROM jsonb_array_elements(business->'packages') AS p(item) ORDER BY item->>'di'))
$$;

CREATE FUNCTION orth_governance.udi_source_di_matches(target_release uuid, source_di text)
RETURNS TABLE (record_key text, record_id text, matched_kind text, source jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $$
    SELECT m.record_key, m.batch_id::text || '.' || m.ordinal,
        CASE WHEN r.business->>'di' = source_di THEN 'device' ELSE 'package' END,
        r.business->'source'
    FROM orth_catalog.udi_source_member m JOIN orth_governance.udi_record r USING (batch_id, ordinal)
    WHERE m.release_id = target_release AND (r.business->>'di' = source_di
        OR (r.business->'packages') @> jsonb_build_array(jsonb_build_object('di', source_di))
    )
$$;

-- A second device or a package carrying the same DI makes the input ambiguous.
CREATE FUNCTION orth_governance.udi_source_unique_di(target_release uuid, source_di text) RETURNS boolean
LANGUAGE sql STABLE SET search_path TO pg_catalog, pg_temp AS $$
    SELECT count(*) = 1 FROM orth_governance.udi_source_di_matches(target_release, source_di)
$$;

-- Resolve the actual detail selected by #30. Different original records can
-- have the same business projection, including different reported NHSA codes.
CREATE VIEW orth_governance.udi_source_reviewed_detail_v1 AS
SELECT a.matter_id, a.di, a.namespace, a.value, a.event_seq, approval.revision AS matter_revision,
    detail.raw, detail.business, detail.version_order, detail.correction_order
FROM orth_catalog.code_association a
JOIN orth_governance.code_association_event approval ON approval.seq = a.event_seq
JOIN orth_governance.udi_confirmation confirmed ON confirmed.system_id = a.udi_id
JOIN orth_governance.udi_record detail USING (batch_id, ordinal)
JOIN orth_governance.udi_batch batch ON batch.id = confirmed.batch_id
WHERE approval.source_revision = md5(jsonb_build_array(detail.batch_id::text || '.' || detail.ordinal,
    detail.business, true, batch.sha256)::text);

-- Either source intake or the #30 decision can come first.
CREATE FUNCTION orth_governance.bind_udi_source_review(target_release uuid, previous_release uuid,
    target_matter text) RETURNS void
LANGUAGE sql SET search_path TO pg_catalog, pg_temp AS $$
    INSERT INTO orth_governance.udi_source_association_review
        (release_id, record_key, matter_id, event_seq, catalog_revision)
    SELECT target_release, m.record_key, detail.matter_id, detail.event_seq, concat_ws(':', c.version, c.intake_id)
    FROM orth_governance.udi_source_reviewed_detail_v1 detail
    JOIN orth_governance.association_catalog_v1 c
      ON (c.namespace, c.value) = (detail.namespace, detail.value)
    JOIN orth_catalog.udi_source_member m
      ON m.release_id = target_release AND m.record_key = detail.raw->>'deviceRecordKey'
    JOIN orth_governance.udi_record official ON (official.batch_id, official.ordinal) = (m.batch_id, m.ordinal)
    WHERE (target_matter IS NULL OR detail.matter_id = target_matter)
      -- #30 stores the offered matter revision, which includes the previous
      -- decision and the catalog evidence current at the time of review.
      AND detail.matter_revision = md5(jsonb_build_array(c.id, concat_ws(':', c.version, c.intake_id), (
          SELECT max(prior.seq) FROM orth_governance.code_association_event prior
          WHERE prior.matter_id = detail.matter_id AND prior.seq < detail.event_seq AND prior.action <> 'blocked'
      ))::text)
      AND (c.intake_id IS NULL OR c.intake_sha = c.evidence->>'sha256')
      AND (official.version_order, official.correction_order) = (detail.version_order, detail.correction_order)
      AND orth_governance.udi_source_association_basis(official.raw, official.business) =
          orth_governance.udi_source_association_basis(detail.raw, detail.business)
      AND orth_governance.udi_source_unique_di(m.release_id, detail.di)
      AND EXISTS (
          SELECT 1 FROM orth_governance.association_di_proof_v1 proof
          WHERE proof.id = c.id AND proof.di = detail.di
            AND proof.packaging->>'description' = '最小销售单元'
            AND proof.packaging->>'quantity' = detail.business->>'package_quantity'
            AND proof.evidence @> jsonb_build_array(jsonb_build_object('url', detail.business#>>'{source,url}'))
      )
      AND cardinality(c.codes) > 0
      AND NOT EXISTS (
          SELECT 1 FROM regexp_split_to_table(coalesce(official.raw->>'ybbm', ''), '[[:space:],，;；、]+') AS nhsa(code)
          WHERE nhsa.code <> '' AND NOT (nhsa.code = ANY(c.codes))
      )
      AND NOT EXISTS (
          SELECT 1 FROM orth_catalog.udi_source_member prior
          WHERE prior.release_id = previous_release AND prior.record_key = m.record_key
      )
    ON CONFLICT (release_id, matter_id) DO UPDATE
    SET record_key = EXCLUDED.record_key, event_seq = EXCLUDED.event_seq, catalog_revision = EXCLUDED.catalog_revision
$$;

CREATE FUNCTION orth_governance.switch_udi_source_associations() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $$
DECLARE
    prior_release uuid;
    receipt jsonb;
BEGIN
    IF TG_OP = 'UPDATE' THEN
        prior_release := OLD.release_id;
        IF NEW.release_id = prior_release THEN RETURN NEW; END IF;
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('code-association:decision', 0));

    -- Only a forward transition consumes the target's T1 receipt. Rollback uses
    -- the reviews already bound to that target, including any pending gaps.
    SELECT r.receipt INTO receipt FROM orth_catalog.udi_source_release r
    WHERE r.id = NEW.release_id AND r.scope = NEW.scope AND r.predecessor IS NOT DISTINCT FROM prior_release;
    IF NOT FOUND THEN RETURN NEW; END IF;

    INSERT INTO orth_governance.udi_source_association_review
        (release_id, record_key, matter_id, event_seq, catalog_revision)
    SELECT target.release_id, prior.record_key, prior.matter_id, prior.event_seq, prior.catalog_revision
    FROM orth_governance.udi_source_association_review prior
    JOIN orth_catalog.udi_source_member target
      ON target.release_id = NEW.release_id AND target.record_key = prior.record_key
    JOIN orth_governance.udi_record device ON (device.batch_id, device.ordinal) = (target.batch_id, target.ordinal)
    JOIN orth_catalog.udi_source_member previous
      ON (previous.release_id, previous.record_key) = (prior.release_id, prior.record_key)
    JOIN orth_governance.udi_record original ON (original.batch_id, original.ordinal) = (previous.batch_id, previous.ordinal)
    WHERE prior.release_id = prior_release
      AND orth_governance.udi_source_association_basis(device.raw, device.business) =
          orth_governance.udi_source_association_basis(original.raw, original.business)
      AND orth_governance.udi_source_unique_di(target.release_id, device.business->>'di')
      AND NOT EXISTS (
          SELECT 1 FROM jsonb_to_recordset(receipt->'rows') AS r(record_key text, review_associations boolean)
          WHERE r.record_key = prior.record_key AND r.review_associations
      )
    ON CONFLICT (release_id, matter_id) DO UPDATE
    SET record_key = EXCLUDED.record_key, event_seq = EXCLUDED.event_seq, catalog_revision = EXCLUDED.catalog_revision
    WHERE EXCLUDED.event_seq > udi_source_association_review.event_seq;
    PERFORM orth_governance.bind_udi_source_review(NEW.release_id, prior_release, NULL);
    RETURN NEW;
END
$$;

CREATE TRIGGER udi_source_associations_on_switch
AFTER INSERT OR UPDATE OF release_id ON orth_catalog.udi_source_head
FOR EACH ROW EXECUTE FUNCTION orth_governance.switch_udi_source_associations();

CREATE FUNCTION orth_governance.review_current_udi_source_association() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $$
BEGIN
    -- The #30 decision holds the same lock as the head switch.
    PERFORM orth_governance.bind_udi_source_review(h.release_id, NULL, NEW.matter_id)
    FROM orth_catalog.udi_source_head h;
    RETURN NEW;
END
$$;

CREATE TRIGGER udi_source_associations_on_review
AFTER INSERT OR UPDATE OF event_seq ON orth_catalog.code_association
FOR EACH ROW EXECUTE FUNCTION orth_governance.review_current_udi_source_association();

-- At upgrade, attach an existing #30 review only to the current release and
-- only when its independently approved detail matches the exact record version.
SELECT orth_governance.bind_udi_source_review(h.release_id, NULL, NULL)
FROM orth_catalog.udi_source_head h;

CREATE VIEW orth_catalog.udi_source_associations_v1 AS
SELECT h.scope, h.release_id, m.record_key, m.business->>'di' AS di,
    c.namespace, c.value, c.codes AS nhsa_27, c.snapshot->'component' AS component
FROM orth_catalog.udi_source_head h
JOIN orth_governance.udi_source_association_review review USING (release_id)
JOIN orth_catalog.udi_source_sample_v1 m USING (release_id, record_key)
JOIN orth_catalog.code_association active ON active.matter_id = review.matter_id
JOIN orth_governance.association_catalog_v1 c
    ON (c.namespace, c.value) = (active.namespace, active.value)
    AND concat_ws(':', c.version, c.intake_id) = review.catalog_revision
WHERE active.di = m.business->>'di'
  AND NOT EXISTS (
      SELECT 1 FROM orth_governance.code_association_event event
      WHERE event.matter_id = review.matter_id AND event.action = 'revoke' AND event.seq > review.event_seq
  );

CREATE VIEW orth_governance.udi_source_association_status_v1 AS
SELECT detail.matter_id, h.scope, h.release_id, m.record_key, r.business->'source' AS source,
    m.batch_id::text || '.' || m.ordinal AS record_id,
    CASE WHEN published.record_key IS NULL THEN 'pending' ELSE 'published' END AS status,
    (SELECT jsonb_agg(to_jsonb(hit) ORDER BY hit.record_key)
        FROM orth_governance.udi_source_di_matches(h.release_id, detail.di) hit) AS matches
FROM orth_governance.udi_source_reviewed_detail_v1 detail
JOIN orth_catalog.udi_source_head h ON true
JOIN orth_catalog.udi_source_member m ON m.release_id = h.release_id AND m.record_key = detail.raw->>'deviceRecordKey'
JOIN orth_governance.udi_record r ON (r.batch_id, r.ordinal) = (m.batch_id, m.ordinal)
LEFT JOIN orth_catalog.udi_source_associations_v1 published
  ON published.release_id = h.release_id AND published.record_key = m.record_key
    AND (published.namespace, published.value) = (detail.namespace, detail.value);

CREATE INDEX udi_confirmation_system_id ON orth_governance.udi_confirmation (system_id);

REVOKE ALL ON FUNCTION orth_governance.udi_source_association_basis(jsonb, jsonb),
    orth_governance.udi_source_unique_di(uuid, text),
    orth_governance.udi_source_di_matches(uuid, text),
    orth_governance.bind_udi_source_review(uuid, uuid, text),
    orth_governance.switch_udi_source_associations(),
    orth_governance.review_current_udi_source_association() FROM PUBLIC;
GRANT SELECT ON orth_catalog.udi_source_associations_v1 TO orth_application;
GRANT SELECT ON orth_governance.udi_source_association_status_v1 TO orth_governance;
GRANT EXECUTE ON FUNCTION orth_governance.udi_source_di_matches(uuid, text) TO orth_governance;
