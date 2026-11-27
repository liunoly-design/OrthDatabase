CREATE TABLE orth_governance.policy_notice (
    id uuid PRIMARY KEY,
    source_key text NOT NULL UNIQUE
);

CREATE TABLE orth_governance.policy_version (
    id uuid PRIMARY KEY,
    policy_id uuid NOT NULL REFERENCES orth_governance.policy_notice(id),
    sequence bigint GENERATED ALWAYS AS IDENTITY,
    version_label text NOT NULL,
    metadata jsonb NOT NULL,
    published_date text GENERATED ALWAYS AS (metadata->>'published_date') STORED NOT NULL,
    original_name text NOT NULL,
    original_sha256 text NOT NULL CHECK (original_sha256 ~ '^[a-f0-9]{64}$'),
    original_content bytea NOT NULL,
    selector text NOT NULL,
    submitted_by text NOT NULL,
    state text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft','failed','ready','published','withdrawn')),
    attempt integer NOT NULL DEFAULT 0 CHECK (attempt >= 0),
    error text,
    converter text,
    paragraphs jsonb,
    markdown text,
    published_by text,
    published_at timestamptz,
    review_note text,
    withdrawn_by text,
    withdrawn_at timestamptz,
    withdrawal_note text,
    UNIQUE (sequence),
    CHECK (octet_length(original_content) BETWEEN 1 AND 8388608),
    CHECK ((state = 'failed') = (error IS NOT NULL)),
    CHECK ((state IN ('ready','published')) = (markdown IS NOT NULL)),
    CHECK ((state IN ('ready','published')) = (paragraphs IS NOT NULL)),
    CHECK ((state IN ('ready','published')) = (converter IS NOT NULL)),
    CHECK ((state = 'published') = (published_at IS NOT NULL AND published_by IS NOT NULL AND review_note IS NOT NULL)),
    CHECK ((state = 'withdrawn') = (withdrawn_at IS NOT NULL AND withdrawn_by IS NOT NULL AND withdrawal_note IS NOT NULL))
);

CREATE UNIQUE INDEX policy_version_label ON orth_governance.policy_version (policy_id, version_label)
    WHERE state <> 'withdrawn';

CREATE INDEX policy_version_public ON orth_governance.policy_version (policy_id, published_date DESC, sequence DESC)
    WHERE state = 'published';

CREATE TABLE orth_governance.policy_attachment (
    id uuid PRIMARY KEY,
    version_id uuid NOT NULL REFERENCES orth_governance.policy_version(id),
    position integer NOT NULL,
    name text NOT NULL,
    url text,
    sha256 text,
    content bytea,
    approved_for_public boolean NOT NULL,
    UNIQUE (version_id, position),
    CHECK (url IS NOT NULL OR content IS NOT NULL),
    CHECK ((content IS NULL) = (sha256 IS NULL)),
    CHECK (content IS NULL OR octet_length(content) BETWEEN 1 AND 8388608)
);

CREATE FUNCTION orth_governance.check_policy_attachment() RETURNS trigger
LANGUAGE plpgsql SET search_path TO pg_catalog, pg_temp AS $$
BEGIN
    PERFORM 1 FROM orth_governance.policy_version WHERE id = NEW.version_id AND state = 'draft' AND attempt = 0 FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Attachments can only be added at registration' USING ERRCODE = '23514'; END IF;
    RETURN NEW;
END
$$;

CREATE TRIGGER policy_attachment_registration BEFORE INSERT ON orth_governance.policy_attachment
    FOR EACH ROW EXECUTE FUNCTION orth_governance.check_policy_attachment();

CREATE FUNCTION orth_catalog.publish_policy(target uuid, expected_attempt integer, operator_name text, note text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $$
DECLARE
    notice_id uuid;
    candidate orth_governance.policy_version%ROWTYPE;
BEGIN
    IF NULLIF(btrim(operator_name), '') IS NULL OR NULLIF(btrim(note), '') IS NULL
       OR expected_attempt IS NULL OR expected_attempt < 1 THEN RETURN 'invalid'; END IF;
    SELECT policy_id INTO notice_id FROM orth_governance.policy_version WHERE id = target;
    IF NOT FOUND THEN RETURN 'missing'; END IF;
    PERFORM 1 FROM orth_governance.policy_notice WHERE id = notice_id FOR UPDATE;
    SELECT * INTO candidate FROM orth_governance.policy_version WHERE id = target FOR UPDATE;
    IF candidate.attempt <> expected_attempt THEN RETURN 'conversion_changed'; END IF;
    IF candidate.state = 'published' THEN RETURN 'published'; END IF;
    IF candidate.state <> 'ready' THEN RETURN 'state'; END IF;
    IF EXISTS (SELECT 1 FROM orth_governance.policy_version
        WHERE policy_id = notice_id AND state = 'published' AND published_date = candidate.published_date
          AND sequence > candidate.sequence)
        THEN RETURN 'newer_published'; END IF;
    UPDATE orth_governance.policy_version
       SET state = 'published', published_at = clock_timestamp(), published_by = operator_name, review_note = note
       WHERE id = target;
    RETURN 'published';
END
$$;

-- Only approved versions, and only the fields needed by the public policy library.
CREATE VIEW orth_catalog.policy_version_v1 AS
SELECT id, policy_id, published_date, sequence, version_label, markdown,
       jsonb_build_object(
          'title',metadata->'title','summary',metadata->'summary',
          'region',metadata->'region','category',metadata->'category',
          'document_number',metadata->'document_number','round',metadata->'round',
          'published_date',metadata->'published_date','issued_date',metadata->'issued_date',
          'listing_date',metadata->'listing_date','execution_date',metadata->'execution_date',
          'guidance_month',metadata->'guidance_month','source_url',metadata->'source_url'
       ) AS metadata,
       (SELECT jsonb_agg(jsonb_build_object('id', p->'id', 'heading', p->'heading', 'text', p->'text') ORDER BY n)
          FROM jsonb_array_elements(paragraphs) WITH ORDINALITY AS parts(p,n)) AS paragraphs
  FROM orth_governance.policy_version
 WHERE state = 'published';

CREATE VIEW orth_catalog.policy_attachment_v1 AS
SELECT a.version_id, a.id, a.position, a.name, a.url, (a.content IS NOT NULL) AS downloadable
  FROM orth_governance.policy_attachment a JOIN orth_catalog.policy_version_v1 v ON a.version_id = v.id
 WHERE a.approved_for_public;

CREATE FUNCTION orth_catalog.policy_file(notice_id uuid, target_version uuid, target_file uuid)
RETURNS TABLE(name text, content bytea)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO pg_catalog, pg_temp AS $$
    SELECT a.name, a.content
    FROM orth_catalog.policy_version_v1 v JOIN orth_governance.policy_attachment a ON a.version_id = v.id
    WHERE v.policy_id = notice_id AND v.id = target_version AND a.id = target_file
      AND a.approved_for_public AND a.content IS NOT NULL
$$;

CREATE FUNCTION orth_catalog.policy_search_text(value text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SET search_path TO pg_catalog, pg_temp AS $$
    SELECT regexp_replace(lower(normalize(value, NFKC)), '[[:space:][:punct:]〔〕【】《》—－…，。；：、·￥©®™＋×÷]', '', 'g')
$$;

CREATE FUNCTION orth_governance.keep_published_policy() RETURNS trigger
LANGUAGE plpgsql SET search_path TO pg_catalog, pg_temp AS $$
BEGIN
    IF OLD.state IN ('published', 'withdrawn') THEN
        RAISE EXCEPTION 'Published and withdrawn policy versions are immutable' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END
$$;

CREATE TRIGGER published_policy_immutable BEFORE UPDATE ON orth_governance.policy_version
    FOR EACH ROW EXECUTE FUNCTION orth_governance.keep_published_policy();

REVOKE ALL ON orth_governance.policy_notice, orth_governance.policy_version, orth_governance.policy_attachment,
    orth_catalog.policy_version_v1, orth_catalog.policy_attachment_v1 FROM PUBLIC;
REVOKE ALL ON FUNCTION orth_governance.check_policy_attachment(), orth_catalog.publish_policy(uuid,integer,text,text),
    orth_catalog.policy_file(uuid,uuid,uuid), orth_governance.keep_published_policy(),
    orth_catalog.policy_search_text(text) FROM PUBLIC;
GRANT SELECT, INSERT ON orth_governance.policy_notice, orth_governance.policy_version, orth_governance.policy_attachment TO orth_governance;
REVOKE INSERT ON orth_governance.policy_version FROM orth_governance;
GRANT INSERT (id,policy_id,version_label,metadata,original_name,original_sha256,original_content,selector,submitted_by)
    ON orth_governance.policy_version TO orth_governance;
GRANT UPDATE (selector,state,attempt,error,converter,paragraphs,markdown,withdrawn_at,withdrawn_by,withdrawal_note) ON orth_governance.policy_version TO orth_governance;
GRANT EXECUTE ON FUNCTION orth_catalog.publish_policy(uuid,integer,text,text) TO orth_publisher;
GRANT SELECT ON orth_catalog.policy_version_v1, orth_catalog.policy_attachment_v1 TO orth_application;
GRANT EXECUTE ON FUNCTION orth_catalog.policy_file(uuid,uuid,uuid) TO orth_application;
GRANT EXECUTE ON FUNCTION orth_catalog.policy_search_text(text) TO orth_application;
