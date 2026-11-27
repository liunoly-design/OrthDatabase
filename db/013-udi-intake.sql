CREATE TABLE orth_governance.udi_batch (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    kind text NOT NULL CHECK (kind IN ('detail', 'package')),
    version text NOT NULL,
    original_url text NOT NULL,
    file_name text NOT NULL,
    sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    archive_sha256 text CHECK (archive_sha256 ~ '^[0-9a-f]{64}$'),
    archive_md5 text CHECK (archive_md5 ~ '^[0-9a-f]{32}$'),
    mapping text NOT NULL,
    operator_name text NOT NULL CHECK (btrim(operator_name) <> ''),
    registered_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    total integer NOT NULL CHECK (total >= 0),
    failed integer NOT NULL CHECK (failed BETWEEN 0 AND total),
    error text,
    CHECK ((kind = 'package') = (archive_sha256 IS NOT NULL AND archive_md5 IS NOT NULL)),
    UNIQUE (kind, original_url, sha256)
);

CREATE TABLE orth_governance.udi_record (
    batch_id uuid NOT NULL REFERENCES orth_governance.udi_batch(id),
    ordinal integer NOT NULL CHECK (ordinal > 0),
    location text NOT NULL,
    raw jsonb NOT NULL,
    business jsonb,
    issues jsonb NOT NULL,
    version_order integer,
    correction_order integer,
    PRIMARY KEY (batch_id, ordinal)
);
CREATE INDEX udi_record_di ON orth_governance.udi_record ((business->>'di'), batch_id, ordinal);
CREATE INDEX udi_record_category ON orth_governance.udi_record ((business->>'nmpa_classification_code'), batch_id, ordinal);

-- Store approved versions separately from intake. The public view exposes only the explicit business projection.
CREATE TABLE orth_catalog.udi_publication (
    system_id text NOT NULL CHECK (system_id ~ '^udi_[0-9a-f]{32}$'),
    version_order integer NOT NULL,
    correction_order integer NOT NULL,
    business jsonb NOT NULL,
    batch_id uuid NOT NULL,
    ordinal integer NOT NULL,
    published_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (system_id, version_order, correction_order),
    UNIQUE (batch_id, ordinal),
    FOREIGN KEY (batch_id, ordinal) REFERENCES orth_governance.udi_record(batch_id, ordinal)
);

CREATE TABLE orth_governance.udi_confirmation (
    batch_id uuid NOT NULL,
    ordinal integer NOT NULL,
    system_id text NOT NULL,
    version_order integer NOT NULL,
    correction_order integer NOT NULL,
    reviewer text NOT NULL CHECK (btrim(reviewer) <> ''),
    note text NOT NULL CHECK (btrim(note) <> ''),
    confirmed_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (batch_id, ordinal),
    FOREIGN KEY (batch_id, ordinal) REFERENCES orth_governance.udi_record(batch_id, ordinal),
    FOREIGN KEY (system_id, version_order, correction_order)
      REFERENCES orth_catalog.udi_publication(system_id, version_order, correction_order)
);

CREATE VIEW orth_catalog.udi_v1 AS
    SELECT DISTINCT ON (system_id) system_id, business
    FROM orth_catalog.udi_publication
    ORDER BY system_id, version_order DESC, correction_order DESC;

CREATE FUNCTION orth_catalog.publish_udi(candidate_batch uuid, candidate_row integer, expected_version text,
    operator_name text, review_note text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $$
DECLARE
    candidate orth_governance.udi_record%ROWTYPE;
    candidate_kind text;
    existing orth_catalog.udi_publication%ROWTYPE;
    stable_id text;
BEGIN
    SELECT row.* INTO candidate FROM orth_governance.udi_record row
        WHERE (row.batch_id, row.ordinal) = (candidate_batch, candidate_row);
    SELECT kind INTO candidate_kind FROM orth_governance.udi_batch WHERE id = candidate_batch;
    IF candidate_kind <> 'detail' OR candidate.business IS NULL OR candidate.issues <> '[]'::jsonb
        OR candidate.business->>'version' IS DISTINCT FROM expected_version THEN
        RETURN NULL;
    END IF;
    stable_id := 'udi_' || md5(jsonb_build_array('nmpa', upper(candidate.business->>'issuer'), candidate.business->>'di')::text);
    PERFORM pg_advisory_xact_lock(hashtextextended(stable_id, 0));
    SELECT * INTO existing FROM orth_catalog.udi_publication
        WHERE system_id = stable_id ORDER BY version_order DESC, correction_order DESC LIMIT 1;
    IF FOUND AND (existing.version_order, existing.correction_order) >
        (candidate.version_order, candidate.correction_order) THEN
        RETURN NULL;
    END IF;
    IF (existing.version_order, existing.correction_order) = (candidate.version_order, candidate.correction_order) THEN
        IF existing.business <> candidate.business THEN RETURN NULL; END IF;
    ELSE
        INSERT INTO orth_catalog.udi_publication(system_id, version_order, correction_order, business, batch_id, ordinal)
            VALUES (stable_id, candidate.version_order, candidate.correction_order, candidate.business, candidate_batch, candidate_row);
    END IF;
    INSERT INTO orth_governance.udi_confirmation(batch_id, ordinal, system_id, version_order, correction_order, reviewer, note)
        VALUES (candidate_batch, candidate_row, stable_id, candidate.version_order, candidate.correction_order, operator_name, review_note)
        ON CONFLICT (batch_id, ordinal) DO NOTHING;
    RETURN stable_id;
END
$$;

REVOKE ALL ON FUNCTION orth_catalog.publish_udi(uuid, integer, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orth_catalog.publish_udi(uuid, integer, text, text, text) TO orth_publisher;
GRANT SELECT, INSERT ON orth_governance.udi_batch, orth_governance.udi_record TO orth_governance;
GRANT SELECT ON orth_catalog.udi_v1 TO orth_application;
GRANT SELECT ON orth_governance.udi_confirmation TO orth_governance;
