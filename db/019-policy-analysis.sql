CREATE TABLE orth_governance.policy_index_run (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    version_id uuid NOT NULL REFERENCES orth_governance.policy_version(id),
    conversion_attempt integer NOT NULL,
    algorithm text NOT NULL,
    processed_by text NOT NULL,
    processed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    error text
);

CREATE INDEX policy_index_run_version ON orth_governance.policy_index_run(version_id, id DESC);

CREATE FUNCTION orth_catalog.policy_index_terms(value text) RETURNS text[]
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SET search_path TO pg_catalog, pg_temp AS $$
    SELECT ARRAY(
        SELECT DISTINCT term
        FROM regexp_matches(lower(normalize(value, NFKC)),
             '([一-鿿㐀-䶿]+|[a-z0-9]+(?:-[a-z0-9]+)*)', 'g') AS matches(words)
        CROSS JOIN LATERAL (
            SELECT substr(words[1], n, 2) AS term
              FROM generate_series(1, length(words[1]) - 1) AS positions(n)
             WHERE words[1] ~ '^[一-鿿㐀-䶿]'
            UNION ALL
            SELECT words[1] WHERE words[1] !~ '^[一-鿿㐀-䶿]'
        ) AS terms
        ORDER BY term
    )
$$;

CREATE TABLE orth_governance.policy_index_segment (
    run_id bigint NOT NULL REFERENCES orth_governance.policy_index_run(id),
    position integer NOT NULL,
    paragraph_id text NOT NULL,
    heading boolean NOT NULL,
    section_title text NOT NULL,
    body text NOT NULL,
    source_position text NOT NULL,
    terms text[] GENERATED ALWAYS AS (orth_catalog.policy_index_terms(body)) STORED,
    PRIMARY KEY (run_id, position),
    UNIQUE (run_id, paragraph_id)
);

CREATE INDEX policy_index_segment_terms ON orth_governance.policy_index_segment USING gin (terms) WHERE NOT heading;

CREATE FUNCTION orth_governance.build_policy_index(target uuid, operator_name text) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $$
DECLARE
    source orth_governance.policy_version%ROWTYPE;
    run bigint;
BEGIN
    SELECT * INTO source FROM orth_governance.policy_version
      WHERE id = target AND state = 'published' FOR NO KEY UPDATE;
    IF NOT FOUND OR NULLIF(btrim(operator_name), '') IS NULL THEN RETURN NULL; END IF;
    BEGIN
        INSERT INTO orth_governance.policy_index_run(version_id, conversion_attempt, algorithm, processed_by)
        VALUES (target, source.attempt, 'policy-paragraph-bigram/v1', operator_name) RETURNING id INTO run;
        INSERT INTO orth_governance.policy_index_segment
            (run_id, position, paragraph_id, heading, section_title, body, source_position)
        WITH parts AS (
            SELECT p, n, max(n) FILTER (WHERE (p->>'heading')::boolean) OVER (ORDER BY n) AS section
            FROM jsonb_array_elements(source.paragraphs) WITH ORDINALITY AS paragraphs(p,n)
        )
        SELECT run, part.n, part.p->>'id', (part.p->>'heading')::boolean,
               COALESCE(heading.p->>'text', source.metadata->>'title'),
               part.p->>'text', part.p->>'source_position'
        FROM parts part LEFT JOIN parts heading ON heading.n = part.section;
        IF NOT FOUND THEN RAISE EXCEPTION 'No paragraphs' USING ERRCODE = '23514'; END IF;
    EXCEPTION WHEN OTHERS THEN
        INSERT INTO orth_governance.policy_index_run(version_id, conversion_attempt, algorithm, processed_by, error)
        VALUES (target, source.attempt, 'policy-paragraph-bigram/v1', operator_name,
                '索引构建失败（' || SQLSTATE || '），可保留原件并重试。') RETURNING id INTO run;
    END;
    RETURN run;
END
$$;

CREATE FUNCTION orth_governance.index_policy_on_publication() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $$
BEGIN
    PERFORM orth_governance.build_policy_index(NEW.id, NEW.published_by);
    RETURN NEW;
END
$$;

CREATE TRIGGER index_policy_publication AFTER UPDATE OF state ON orth_governance.policy_version
    FOR EACH ROW WHEN (NEW.state = 'published' AND OLD.state <> 'published')
    EXECUTE FUNCTION orth_governance.index_policy_on_publication();

-- Install indexes for versions approved before this migration, including their historical directories.
SELECT orth_governance.build_policy_index(id, 'migration-019')
    FROM orth_governance.policy_version WHERE state = 'published';

CREATE VIEW orth_catalog.policy_index_file_v1 AS
SELECT v.id, v.policy_id, v.version_label, v.published_date, v.metadata,
       active.id AS run_id, active.algorithm, active.processed_at AS indexed_at,
       (v.id = current_version.id) AS current_version
FROM orth_catalog.policy_version_v1 v
JOIN LATERAL (
    SELECT r.id, r.algorithm, r.processed_at FROM orth_governance.policy_index_run r
    WHERE r.version_id = v.id AND r.error IS NULL ORDER BY r.id DESC LIMIT 1
) active ON true
JOIN LATERAL (
    SELECT current.id FROM orth_catalog.policy_version_v1 current WHERE current.policy_id = v.policy_id
    ORDER BY current.published_date DESC, current.sequence DESC LIMIT 1
) current_version ON true;

CREATE VIEW orth_catalog.policy_index_segment_v1 AS
SELECT f.id, f.policy_id, f.current_version, s.position, s.paragraph_id, s.heading, s.section_title, s.body, s.terms
FROM orth_catalog.policy_index_file_v1 f
JOIN orth_governance.policy_index_segment s ON s.run_id = f.run_id;

REVOKE ALL ON orth_governance.policy_index_run, orth_governance.policy_index_segment,
    orth_catalog.policy_index_file_v1, orth_catalog.policy_index_segment_v1 FROM PUBLIC;
REVOKE ALL ON FUNCTION orth_catalog.policy_index_terms(text),
    orth_governance.build_policy_index(uuid,text), orth_governance.index_policy_on_publication() FROM PUBLIC;
GRANT SELECT ON orth_catalog.policy_index_file_v1, orth_catalog.policy_index_segment_v1 TO orth_application;
GRANT EXECUTE ON FUNCTION orth_catalog.policy_index_terms(text) TO orth_application;
GRANT SELECT ON orth_governance.policy_index_run, orth_governance.policy_index_segment TO orth_governance;
GRANT EXECUTE ON FUNCTION orth_governance.build_policy_index(uuid,text) TO orth_governance;

CREATE TABLE orth_governance.collected_index_file (
    id uuid PRIMARY KEY,
    sequence bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
    title text NOT NULL,
    source text NOT NULL,
    version_label text NOT NULL,
    original_name text NOT NULL,
    original_sha256 text NOT NULL CHECK (original_sha256 ~ '^[a-f0-9]{64}$'),
    original_content bytea NOT NULL CHECK (octet_length(original_content) BETWEEN 1 AND 8388608),
    selector text NOT NULL,
    approved_by text NOT NULL,
    approved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    nhsa_batch_id uuid REFERENCES orth_governance.nhsa_batch(id),
    nhsa_record_ordinal integer,
    FOREIGN KEY (nhsa_batch_id, nhsa_record_ordinal) REFERENCES orth_governance.nhsa_record(batch_id, ordinal),
    CHECK (nhsa_record_ordinal IS NULL OR nhsa_batch_id IS NOT NULL),
    UNIQUE (source, version_label, original_sha256, original_name)
);

CREATE TABLE orth_governance.collected_index_run (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    file_id uuid NOT NULL REFERENCES orth_governance.collected_index_file(id),
    algorithm text NOT NULL,
    selector text NOT NULL,
    processed_by text NOT NULL,
    processed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    converter text,
    segments jsonb,
    error text,
    CHECK ((error IS NULL) = (converter IS NOT NULL)),
    CHECK ((error IS NULL) = (segments IS NOT NULL))
);

CREATE INDEX collected_index_run_file ON orth_governance.collected_index_run(file_id, id DESC);

-- These tables carry collection processing approval only. They have no path to the public index.
REVOKE ALL ON orth_governance.collected_index_file, orth_governance.collected_index_run FROM PUBLIC;
GRANT SELECT, INSERT ON orth_governance.collected_index_file, orth_governance.collected_index_run TO orth_governance;

-- Lock only the registered file. The operator role has no UPDATE grant on the original.
CREATE FUNCTION orth_governance.lock_collected_index_file(target uuid) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $$
    SELECT EXISTS (SELECT 1 FROM orth_governance.collected_index_file WHERE id = target FOR UPDATE)
$$;
REVOKE ALL ON FUNCTION orth_governance.lock_collected_index_file(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orth_governance.lock_collected_index_file(uuid) TO orth_governance;
