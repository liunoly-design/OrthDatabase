CREATE TABLE orth_governance.udi_archive_batch (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    kind text NOT NULL CHECK (kind IN ('full', 'day')),
    release_date date NOT NULL,
    digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
    mapping text NOT NULL,
    scan jsonb,
    registered_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (kind, release_date, digest)
);
CREATE TABLE orth_governance.udi_archive_origin (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    batch_id uuid NOT NULL REFERENCES orth_governance.udi_archive_batch(id),
    original_url text NOT NULL,
    file_name text NOT NULL,
    outer_sha256 text NOT NULL CHECK (outer_sha256 ~ '^[0-9a-f]{64}$'),
    outer_md5 text NOT NULL CHECK (outer_md5 ~ '^[0-9a-f]{32}$'),
    nested_archive text,
    advertised_count int CHECK (advertised_count >= 0),
    operator_name text NOT NULL CHECK (btrim(operator_name) <> ''),
    registered_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE NULLS NOT DISTINCT (batch_id, original_url, outer_sha256, file_name, nested_archive, advertised_count)
);
CREATE TABLE orth_governance.udi_archive_part (
    batch_id uuid NOT NULL REFERENCES orth_governance.udi_archive_batch(id),
    part int NOT NULL,
    member text NOT NULL,
    created text NOT NULL,
    advertised int NOT NULL,
    declared int NOT NULL,
    actual int NOT NULL,
    repaired int NOT NULL,
    PRIMARY KEY (batch_id, part)
);
CREATE TABLE orth_governance.udi_archive_record (
    batch_id uuid NOT NULL REFERENCES orth_governance.udi_archive_batch(id),
    part int NOT NULL,
    ordinal int NOT NULL,
    record_key text,
    version_order int,
    correction_order int,
    fingerprint bytea NOT NULL,
    association_basis bytea NOT NULL,
    di text,
    package_dis text[] NOT NULL,
    business jsonb,
    reported_insurance text NOT NULL,
    issues text[] NOT NULL,
    repairs jsonb,
    PRIMARY KEY (batch_id, part, ordinal)
);
CREATE INDEX udi_archive_record_key ON orth_governance.udi_archive_record (batch_id, record_key);
CREATE INDEX udi_archive_record_failed ON orth_governance.udi_archive_record (batch_id, part, ordinal)
    WHERE cardinality(issues)>0 OR record_key IS NULL;
CREATE INDEX udi_archive_record_di ON orth_governance.udi_archive_record (batch_id, di);
CREATE INDEX udi_archive_package_di ON orth_governance.udi_archive_record USING gin (package_dis)
    WHERE cardinality(package_dis) > 0;

CREATE TABLE orth_catalog.udi_production_release (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    predecessor uuid REFERENCES orth_catalog.udi_production_release(id),
    batch_id uuid NOT NULL UNIQUE REFERENCES orth_governance.udi_archive_batch(id),
    receipt jsonb NOT NULL
);
CREATE TABLE orth_catalog.udi_production_head (
    scope text PRIMARY KEY CHECK (scope = 'production'),
    release_id uuid NOT NULL REFERENCES orth_catalog.udi_production_release(id)
);
CREATE TABLE orth_catalog.udi_production_delta (
    release_id uuid NOT NULL REFERENCES orth_catalog.udi_production_release(id),
    record_key text NOT NULL,
    part int NOT NULL,
    ordinal int NOT NULL,
    previous_batch uuid,
    previous_part int,
    previous_ordinal int,
    review_associations boolean NOT NULL,
    PRIMARY KEY (release_id, record_key)
);
CREATE TABLE orth_governance.udi_production_transition (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    action text NOT NULL CHECK (action IN ('publish', 'rollback', 'republish')),
    from_release uuid REFERENCES orth_catalog.udi_production_release(id),
    to_release uuid NOT NULL REFERENCES orth_catalog.udi_production_release(id),
    operator_name text NOT NULL CHECK (btrim(operator_name) <> ''),
    note text NOT NULL CHECK (btrim(note) <> ''),
    checked_failed_count int CHECK (checked_failed_count > 0),
    operated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE FUNCTION orth_catalog.udi_production_lineage(baseline uuid)
RETURNS TABLE (id uuid, batch_id uuid, depth int)
LANGUAGE sql STABLE SET search_path TO pg_catalog, pg_temp AS $$
    WITH RECURSIVE ancestry(id, batch_id, predecessor, depth) AS (
        SELECT r.id, r.batch_id, r.predecessor, 0 FROM orth_catalog.udi_production_release r WHERE r.id = baseline
        UNION ALL
        SELECT r.id, r.batch_id, r.predecessor, a.depth + 1
        FROM ancestry a JOIN orth_catalog.udi_production_release r ON r.id = a.predecessor
    )
    SELECT id, batch_id, depth FROM ancestry
$$;

CREATE FUNCTION orth_catalog.udi_production_compare(candidate uuid, baseline uuid)
RETURNS TABLE (part int, ordinal int, record_key text, outcome text, review_associations boolean,
    previous_batch uuid, previous_part int, previous_ordinal int)
LANGUAGE sql STABLE SET search_path TO pg_catalog, pg_temp AS $$
    WITH lineage AS (SELECT * FROM orth_catalog.udi_production_lineage(baseline)),
    incoming AS (
        SELECT r.*, count(*) OVER (PARTITION BY r.record_key) AS key_count
        FROM orth_governance.udi_archive_record r WHERE r.batch_id = candidate
    )
    SELECT n.part, n.ordinal, n.record_key,
        CASE
            WHEN cardinality(n.issues) > 0 OR n.record_key IS NULL THEN 'failed'
            WHEN n.key_count > 1 THEN 'conflict'
            WHEN p.batch_id IS NULL THEN 'added'
            WHEN (n.version_order, n.correction_order) < (p.version_order, p.correction_order) THEN 'older'
            WHEN (n.version_order, n.correction_order) > (p.version_order, p.correction_order) THEN 'changed'
            WHEN n.fingerprint = p.fingerprint THEN 'duplicate'
            ELSE 'conflict'
        END,
        coalesce((n.version_order, n.correction_order) > (p.version_order, p.correction_order)
            AND n.association_basis <> p.association_basis AND n.key_count = 1 AND cardinality(n.issues) = 0, false),
        p.batch_id, p.part, p.ordinal
    FROM incoming n
    LEFT JOIN LATERAL (
        SELECT r.batch_id, r.part, r.ordinal, r.version_order, r.correction_order, r.fingerprint, r.association_basis
        FROM lineage l JOIN orth_governance.udi_archive_record r
          ON r.batch_id = l.batch_id AND r.record_key = n.record_key
        WHERE EXISTS (SELECT 1 FROM orth_catalog.udi_production_delta d WHERE d.release_id=l.id AND d.record_key=r.record_key)
           OR EXISTS (SELECT 1 FROM orth_governance.udi_archive_batch b WHERE b.id=l.batch_id AND b.kind='full')
        ORDER BY l.depth LIMIT 1
    ) p ON true
$$;

CREATE FUNCTION orth_catalog.udi_production_receipt(candidate uuid, baseline uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $$
DECLARE
    b orth_governance.udi_archive_batch%ROWTYPE;
    prev_kind text;
    prev_date date;
    prev_created text;
    first_created text;
    advertised int;
    xml_advertised int;
    notice_advertised int;
    notice_conflict boolean;
    conflicting_headers boolean;
    part_mismatch boolean;
    repeated_key boolean := false;
    missing_parts int[];
    blockers text[] := '{}';
    counts jsonb;
    input_rows int;
    date_explained boolean;
    before_cutoff int;
    on_cutoff int;
BEGIN
    SELECT * INTO b FROM orth_governance.udi_archive_batch WHERE id=candidate AND scan IS NOT NULL;
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF baseline IS NOT NULL THEN
        SELECT p.kind, p.release_date, max(s.created)
            INTO prev_kind, prev_date, prev_created
        FROM orth_catalog.udi_production_release r JOIN orth_governance.udi_archive_batch p ON p.id=r.batch_id
        JOIN orth_governance.udi_archive_part s ON s.batch_id=p.id WHERE r.id=baseline
        GROUP BY p.kind, p.release_date;
        IF NOT FOUND THEN RETURN NULL; END IF;
    END IF;

    SELECT min(s.advertised), min(s.created), min(s.advertised) <> max(s.advertised),
           bool_or(s.declared <> s.actual)
        INTO xml_advertised, first_created, conflicting_headers, part_mismatch
    FROM orth_governance.udi_archive_part s WHERE s.batch_id=candidate;
    SELECT min(o.advertised_count), min(o.advertised_count) <> max(o.advertised_count) OR min(o.advertised_count) <> xml_advertised
        INTO notice_advertised, notice_conflict FROM orth_governance.udi_archive_origin o WHERE o.batch_id=candidate;
    advertised := coalesce(notice_advertised, xml_advertised);
    SELECT coalesce(array_agg(expected.part ORDER BY expected.part), '{}') INTO missing_parts
    FROM generate_series(1, (b.scan->>'expected_parts')::int) AS expected(part)
    WHERE NOT EXISTS (SELECT 1 FROM orth_governance.udi_archive_part s WHERE s.batch_id=candidate AND s.part=expected.part);

    input_rows := (b.scan->>'actual')::int;
    before_cutoff := (b.scan->'counts'->>'before')::int;
    on_cutoff := (b.scan->'counts'->>'on')::int;
    date_explained := b.kind = 'full' AND before_cutoff = advertised AND input_rows = before_cutoff + on_cutoff;
    IF input_rows = 0 THEN blockers := array_append(blockers, 'empty_batch'); END IF;
    IF cardinality(missing_parts) > 0 THEN blockers := array_append(blockers, 'missing_parts'); END IF;
    IF coalesce(conflicting_headers OR part_mismatch, true) OR coalesce(notice_conflict, false) OR (b.scan->'counts'->>'invalid')::int > 0 OR
        (b.scan->'counts'->>'after')::int > 0 OR (advertised <> input_rows AND NOT date_explained) THEN
        blockers := array_append(blockers, 'unexplained_count_difference');
    END IF;
    IF EXISTS (SELECT 1 FROM orth_governance.udi_archive_batch x
        WHERE x.kind=b.kind AND x.release_date=b.release_date AND x.id<>b.id AND x.scan IS NOT NULL) THEN
        blockers := array_append(blockers, 'package_conflict');
    END IF;
    IF b.kind = 'full' THEN
        IF baseline IS NOT NULL THEN blockers := array_append(blockers, 'baseline_already_exists'); END IF;
        WITH repeated AS (
            SELECT record_key FROM orth_governance.udi_archive_record
            WHERE batch_id=candidate AND record_key IS NOT NULL GROUP BY record_key HAVING count(*)>1
        ), total AS (
            SELECT count(*) AS conflicts, (b.scan->>'failed')::int AS failures
            FROM repeated k JOIN orth_governance.udi_archive_record r USING (record_key)
            WHERE r.batch_id=candidate AND cardinality(r.issues)=0
        )
        SELECT jsonb_build_object('added', input_rows-conflicts-failures, 'changed', 0, 'duplicate', 0,
            'older', 0, 'conflict', conflicts, 'failed', failures), EXISTS (SELECT 1 FROM repeated)
        INTO counts, repeated_key FROM total;
    ELSE
        IF prev_kind IS NULL OR (prev_kind = 'full' AND
            (b.release_date <> prev_date OR first_created <= prev_created)) OR
            (prev_kind = 'day' AND b.release_date <> prev_date + 1) THEN
            blockers := array_append(blockers, 'coverage_gap');
        END IF;
        WITH compared AS (SELECT outcome, count(*) AS amount
            FROM orth_catalog.udi_production_compare(candidate, baseline) GROUP BY outcome)
        SELECT jsonb_object_agg(kind, coalesce(amount, 0)) INTO counts
        FROM unnest(ARRAY['added','changed','duplicate','older','conflict','failed']) AS kind
        LEFT JOIN compared ON compared.outcome=kind;
    END IF;
    IF repeated_key OR (counts->>'conflict')::int > 0 THEN blockers := array_append(blockers, 'record_conflict'); END IF;
    IF (counts->>'failed')::int > 0 THEN blockers := array_append(blockers, 'record_parse_failed'); END IF;

    RETURN jsonb_build_object('contract_version', 1, 'scope', 'production', 'batch_id', b.id,
        'base_release_id', baseline, 'kind', b.kind, 'release_date', b.release_date, 'content_sha256', b.digest,
        'mapping_version', b.mapping, 'actual_count', input_rows, 'advertised_count', advertised,
        'advertised_count_source', CASE WHEN notice_advertised IS NULL THEN 'xml_header' ELSE 'notice' END,
        'xml_advertised_count', xml_advertised,
        'first_publication_date', b.scan->'counts', 'difference', input_rows-advertised,
        'difference_explained_by_first_publication_date', date_explained AND input_rows <> advertised,
        'expected_parts', (b.scan->>'expected_parts')::int, 'missing_parts', missing_parts,
        'repaired_count', (b.scan->>'repaired')::int, 'counts', counts, 'blockers', blockers);
END
$$;

-- The consumer implementation is installed by the association migration when the tickets are integrated.
-- It runs with the release transaction and must adopt the target version's applicable association evidence.
CREATE FUNCTION orth_catalog.apply_udi_source_association_transition(change jsonb)
RETURNS void LANGUAGE plpgsql SET search_path TO pg_catalog, pg_temp AS $$
BEGIN
    RETURN;
END
$$;

CREATE FUNCTION orth_catalog.switch_udi_production(action text, candidate uuid, expected_head uuid, operator text, review_note text, checked_failed_count int)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $$
DECLARE
    current_release uuid;
    target orth_catalog.udi_production_release%ROWTYPE;
    changed_release uuid;
    result jsonb;
    changes jsonb;
    changed_batch uuid;
    next_action text := action;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('orthdatabase.udi-source.production', 0));
    SELECT release_id INTO current_release FROM orth_catalog.udi_production_head WHERE scope='production';

    IF action = 'publish' THEN
        SELECT * INTO target FROM orth_catalog.udi_production_release WHERE batch_id=candidate;
        IF FOUND AND target.id=current_release AND target.predecessor IS NOT DISTINCT FROM expected_head THEN
            RETURN jsonb_build_object('release_id', target.id, 'receipt', target.receipt);
        END IF;
        IF current_release IS DISTINCT FROM expected_head THEN RETURN NULL; END IF;
        IF target.id IS NOT NULL AND target.predecessor IS DISTINCT FROM expected_head THEN RETURN NULL; END IF;
        result := orth_catalog.udi_production_receipt(candidate, expected_head);
        IF result IS NULL THEN RETURN NULL; END IF;
        IF result->'blockers' <> '[]'::jsonb AND NOT (
            result->>'kind'='full' AND result->'blockers'='["record_parse_failed"]'::jsonb AND
            checked_failed_count IS NOT DISTINCT FROM (result->'counts'->>'failed')::int
        ) THEN RETURN NULL; END IF;
        IF target.id IS NULL THEN
            INSERT INTO orth_catalog.udi_production_release (predecessor, batch_id, receipt)
                VALUES (expected_head, candidate, result) RETURNING * INTO target;
            IF result->>'kind' = 'day' THEN
                INSERT INTO orth_catalog.udi_production_delta
                    (release_id, record_key, part, ordinal, previous_batch, previous_part, previous_ordinal, review_associations)
                SELECT target.id, c.record_key, c.part, c.ordinal, c.previous_batch, c.previous_part,
                    c.previous_ordinal, c.review_associations
                FROM orth_catalog.udi_production_compare(candidate, expected_head) c WHERE c.outcome IN ('added','changed');
            END IF;
        ELSE
            next_action := 'republish';
        END IF;
        changed_release := target.id;
    ELSIF action = 'rollback' THEN
        SELECT t.* INTO target FROM orth_catalog.udi_production_release r
            JOIN orth_catalog.udi_production_release t ON t.id=r.predecessor WHERE r.id=expected_head;
        IF NOT FOUND OR target.id IS DISTINCT FROM candidate THEN RETURN NULL; END IF;
        IF current_release=target.id AND EXISTS (SELECT 1 FROM
            (SELECT a.action, a.from_release, a.to_release FROM orth_governance.udi_production_transition a ORDER BY id DESC LIMIT 1) last
            WHERE last.action='rollback' AND last.from_release=expected_head AND last.to_release=target.id) THEN
            RETURN jsonb_build_object('release_id', target.id, 'receipt', target.receipt);
        END IF;
        IF current_release IS DISTINCT FROM expected_head THEN RETURN NULL; END IF;
        changed_release := current_release;
    ELSE
        RETURN NULL;
    END IF;

    SELECT batch_id INTO changed_batch FROM orth_catalog.udi_production_release WHERE id=changed_release;
    SELECT coalesce(jsonb_agg(jsonb_build_object(
        'record_key', d.record_key,
        'review_associations', d.review_associations OR (action='rollback' AND d.previous_batch IS NULL),
        'before', CASE WHEN action='rollback' THEN pair.current_record ELSE pair.previous_record END,
        'after', CASE WHEN action='rollback' THEN pair.previous_record ELSE pair.current_record END
    ) ORDER BY d.record_key), '[]'::jsonb)
    INTO changes
    FROM orth_catalog.udi_production_delta d
    CROSS JOIN LATERAL (
        SELECT jsonb_build_object('batch_id', changed_batch, 'part', d.part, 'ordinal', d.ordinal) AS current_record,
            CASE WHEN d.previous_batch IS NOT NULL THEN jsonb_build_object('batch_id', d.previous_batch,
                'part', d.previous_part, 'ordinal', d.previous_ordinal) END AS previous_record
    ) pair
    WHERE d.release_id=changed_release;

    INSERT INTO orth_catalog.udi_production_head (scope, release_id) VALUES ('production', target.id)
        ON CONFLICT (scope) DO UPDATE SET release_id=excluded.release_id;
    PERFORM orth_catalog.apply_udi_source_association_transition(jsonb_build_object(
        'contract_version', 1, 'scope', 'production', 'action', next_action,
        'from_release_id', current_release, 'to_release_id', target.id, 'changes', changes));
    INSERT INTO orth_governance.udi_production_transition
        (action, from_release, to_release, operator_name, note, checked_failed_count)
        VALUES (next_action, current_release, target.id, operator, review_note,
            CASE WHEN action='publish' AND result->'blockers' @> '["record_parse_failed"]' THEN checked_failed_count END);

    RETURN jsonb_build_object('release_id', target.id, 'receipt', target.receipt);
END
$$;

CREATE OR REPLACE VIEW orth_catalog.udi_source_head_v1 AS
    SELECT scope, release_id FROM orth_catalog.udi_source_head
    UNION ALL SELECT scope, release_id FROM orth_catalog.udi_production_head;

CREATE FUNCTION orth_catalog.udi_production_lookup(identifier text)
RETURNS TABLE (record_key text, system_id text, business jsonb, correction_order int, reported_insurance text, matched_kind text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $$
    WITH lineage AS (
        SELECT l.* FROM orth_catalog.udi_production_head h
        CROSS JOIN LATERAL orth_catalog.udi_production_lineage(h.release_id) l WHERE h.scope='production'
    ), found AS (
        SELECT l.depth, r.*
        FROM lineage l JOIN orth_governance.udi_archive_record r ON r.batch_id=l.batch_id AND r.di=identifier
        UNION ALL
        SELECT l.depth, r.*
        FROM orth_governance.udi_archive_record r JOIN lineage l ON r.batch_id=l.batch_id
        WHERE cardinality(r.package_dis)>0 AND r.package_dis @> ARRAY[identifier] AND r.di<>identifier
    )
    SELECT r.record_key,
        'udi_' || md5(jsonb_build_array('nmpa', upper(r.business->>'issuer'), r.di)::text),
        r.business || jsonb_build_object('source', jsonb_build_object(
            'title', '国家药监局 UDI 数据发布包', 'url', o.original_url,
            'location', concat(coalesce(o.nested_archive || ' / ', ''), p.member, ' · device 第 ', r.ordinal, ' 条'))),
        r.correction_order,
        (SELECT coalesce(string_agg(DISTINCT code, ' ' ORDER BY code), '')
         FROM regexp_split_to_table(r.reported_insurance, '[[:space:],，;；、]+') AS fields(code)
         WHERE code ~ '^C[0-9]{26}$'),
        CASE WHEN r.di=identifier THEN 'device' ELSE 'package' END
    FROM found r
    JOIN orth_governance.udi_archive_part p USING (batch_id, part)
    JOIN orth_governance.udi_archive_batch b ON b.id=r.batch_id
    CROSS JOIN LATERAL (SELECT mo.original_url, mo.nested_archive FROM orth_governance.udi_archive_origin mo
        WHERE mo.batch_id=r.batch_id ORDER BY mo.id LIMIT 1) o
    WHERE cardinality(r.issues)=0 AND (b.kind='full' OR EXISTS (SELECT 1 FROM lineage l JOIN orth_catalog.udi_production_delta d ON l.id=d.release_id
        WHERE l.depth=r.depth AND d.record_key=r.record_key AND d.part=r.part AND d.ordinal=r.ordinal))
      AND NOT EXISTS (SELECT 1 FROM lineage l JOIN orth_catalog.udi_production_delta d ON l.id=d.release_id
        WHERE l.depth<r.depth AND d.record_key=r.record_key)
$$;

REVOKE ALL ON FUNCTION orth_catalog.udi_production_lineage(uuid), orth_catalog.udi_production_compare(uuid,uuid),
    orth_catalog.udi_production_receipt(uuid,uuid), orth_catalog.udi_production_lookup(text),
    orth_catalog.apply_udi_source_association_transition(jsonb),
    orth_catalog.switch_udi_production(text,uuid,uuid,text,text,int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orth_catalog.udi_production_receipt(uuid,uuid) TO orth_governance;
GRANT EXECUTE ON FUNCTION orth_catalog.udi_production_lookup(text) TO orth_application;
GRANT EXECUTE ON FUNCTION orth_catalog.switch_udi_production(text,uuid,uuid,text,text,int) TO orth_publisher;
GRANT SELECT ON orth_governance.udi_archive_batch, orth_governance.udi_archive_part,
    orth_governance.udi_archive_record, orth_governance.udi_archive_origin TO orth_worker;
GRANT SELECT ON orth_governance.udi_production_transition TO orth_governance;
GRANT INSERT ON orth_governance.udi_archive_batch, orth_governance.udi_archive_part,
    orth_governance.udi_archive_record, orth_governance.udi_archive_origin TO orth_worker;
GRANT UPDATE (scan) ON orth_governance.udi_archive_batch TO orth_worker;

CREATE FUNCTION orth_catalog.udi_production_rows(
    candidate uuid, baseline uuid, after_part int, after_ordinal int, selected_outcome text
) RETURNS TABLE(part int, ordinal int, record_key text, location text, outcome text, review_associations boolean,
    issues text[], repairs jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $$
DECLARE
    batch_kind text;
BEGIN
    SELECT b.kind INTO batch_kind FROM orth_governance.udi_archive_batch b WHERE b.id=candidate;
    IF batch_kind='full' THEN
        RETURN QUERY
        SELECT r.part, r.ordinal, r.record_key,
            concat(p.member, ' · device 第 ', r.ordinal, ' 条'), status.outcome, false, r.issues, r.repairs
        FROM orth_governance.udi_archive_record r JOIN orth_governance.udi_archive_part p USING (batch_id, part)
        CROSS JOIN LATERAL (SELECT CASE
            WHEN cardinality(r.issues)>0 OR r.record_key IS NULL THEN 'failed'
            WHEN EXISTS (SELECT 1 FROM orth_governance.udi_archive_record k
                WHERE k.batch_id=r.batch_id AND k.record_key=r.record_key AND (k.part,k.ordinal)<>(r.part,r.ordinal)) THEN 'conflict'
            ELSE 'added' END AS outcome) status
        WHERE r.batch_id=candidate AND (r.part,r.ordinal)>(after_part,after_ordinal)
          AND (selected_outcome IS DISTINCT FROM 'failed' OR cardinality(r.issues)>0 OR r.record_key IS NULL)
          AND (selected_outcome IS DISTINCT FROM 'repaired' OR r.repairs IS NOT NULL)
          AND (selected_outcome IS NULL OR selected_outcome='repaired' OR selected_outcome=status.outcome)
        ORDER BY r.part,r.ordinal LIMIT 51;
    ELSE
        RETURN QUERY
        SELECT c.part, c.ordinal, c.record_key,
            concat(coalesce(o.nested_archive || ' / ', ''), p.member, ' · device 第 ', c.ordinal, ' 条'),
            c.outcome, c.review_associations, r.issues, r.repairs
        FROM orth_catalog.udi_production_compare(candidate,baseline) c
        JOIN orth_governance.udi_archive_record r ON r.batch_id=candidate AND r.part=c.part AND r.ordinal=c.ordinal
        JOIN orth_governance.udi_archive_part p ON p.batch_id=candidate AND p.part=c.part
        CROSS JOIN LATERAL (SELECT a.nested_archive FROM orth_governance.udi_archive_origin a
            WHERE a.batch_id=candidate ORDER BY a.id LIMIT 1) o
        WHERE (c.part,c.ordinal)>(after_part,after_ordinal)
          AND (selected_outcome IS NULL OR selected_outcome=c.outcome OR (selected_outcome='repaired' AND r.repairs IS NOT NULL))
        ORDER BY c.part,c.ordinal LIMIT 51;
    END IF;
END
$$;

REVOKE ALL ON FUNCTION orth_catalog.udi_production_rows(uuid,uuid,int,int,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orth_catalog.udi_production_rows(uuid,uuid,int,int,text) TO orth_governance;

CREATE VIEW orth_catalog.udi_production_versions_v1 AS
    SELECT id AS release_id, predecessor AS base_release_id, batch_id, receipt
    FROM orth_catalog.udi_production_release;
GRANT SELECT ON orth_catalog.udi_production_versions_v1, orth_catalog.udi_source_head_v1 TO orth_governance;
