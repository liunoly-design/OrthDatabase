CREATE TABLE orth_governance.nhsa_batch (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    kind text NOT NULL CHECK (kind IN ('summary', 'history')),
    version text NOT NULL,
    title text NOT NULL,
    publisher text NOT NULL,
    notice_url text NOT NULL,
    original_url text NOT NULL,
    file_name text NOT NULL,
    sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
    md5 text NOT NULL CHECK (md5 ~ '^[a-f0-9]{32}$'),
    expected_md5 text CHECK (expected_md5 ~ '^[a-f0-9]{32}$'),
    mapping text NOT NULL,
    status text NOT NULL CHECK (status IN ('preview', 'confirmed', 'failed')),
    confirmation_order bigint UNIQUE,
    operator_name text NOT NULL,
    registered_at timestamptz NOT NULL DEFAULT now(),
    confirmed_by text,
    confirmed_at timestamptz,
    columns jsonb NOT NULL DEFAULT '[]',
    total integer NOT NULL DEFAULT 0,
    failed integer NOT NULL DEFAULT 0,
    error text,
    UNIQUE (kind, notice_url, version, sha256),
    CHECK ((status = 'confirmed') = (confirmation_order IS NOT NULL AND confirmed_at IS NOT NULL AND confirmed_by IS NOT NULL)),
    CHECK ((status = 'failed') = (error IS NOT NULL))
);

CREATE SEQUENCE orth_governance.nhsa_confirmation_order;
CREATE INDEX nhsa_batch_lookup ON orth_governance.nhsa_batch (kind, confirmation_order DESC);

CREATE TABLE orth_governance.nhsa_record (
    batch_id uuid NOT NULL REFERENCES orth_governance.nhsa_batch (id),
    ordinal integer NOT NULL,
    code text,
    alternate_code text,
    category text,
    name text,
    company text,
    model text,
    status text NOT NULL CHECK (status IN ('unlinked', 'file_pending', 'failed', 'classification')),
    issues jsonb NOT NULL,
    search_text text NOT NULL,
    location jsonb NOT NULL,
    raw jsonb NOT NULL,
    product_evidence jsonb,
    PRIMARY KEY (batch_id, ordinal)
);

CREATE INDEX nhsa_record_code ON orth_governance.nhsa_record (batch_id, code, ordinal);
CREATE INDEX nhsa_record_alternate ON orth_governance.nhsa_record (batch_id, alternate_code, ordinal) WHERE alternate_code IS NOT NULL;
CREATE INDEX nhsa_record_category ON orth_governance.nhsa_record (batch_id, category, ordinal);

GRANT SELECT, INSERT ON orth_governance.nhsa_batch TO orth_governance;
GRANT UPDATE (columns, total, failed, error, status, confirmation_order, confirmed_by, confirmed_at)
    ON orth_governance.nhsa_batch TO orth_governance;
GRANT SELECT, INSERT ON orth_governance.nhsa_record TO orth_governance;
GRANT USAGE ON SEQUENCE orth_governance.nhsa_confirmation_order TO orth_governance;
