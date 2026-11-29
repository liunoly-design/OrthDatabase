CREATE TABLE orth_governance.stream_intake_batch (
    id text PRIMARY KEY CHECK (id ~ '^[a-f0-9]{64}$'),
    binding_sha256 text NOT NULL,
    scope_sha256 bytea NOT NULL,
    source jsonb NOT NULL,
    manifest jsonb NOT NULL,
    records jsonb NOT NULL,
    parser_version text NOT NULL,
    shard jsonb NOT NULL,
    first_ordinal integer NOT NULL CHECK (first_ordinal > 0),
    last_ordinal integer NOT NULL CHECK (last_ordinal >= first_ordinal),
    next_ordinal integer NOT NULL CHECK (next_ordinal BETWEEN first_ordinal AND last_ordinal + 1),
    next_offset bigint NOT NULL DEFAULT 0 CHECK (next_offset >= 0),
    imported integer NOT NULL DEFAULT 0 CHECK (imported >= 0),
    duplicate integer NOT NULL DEFAULT 0 CHECK (duplicate >= 0),
    rejected integer NOT NULL DEFAULT 0 CHECK (rejected >= 0),
    conflict integer NOT NULL DEFAULT 0 CHECK (conflict >= 0),
    CHECK (next_ordinal - first_ordinal = imported + duplicate + rejected + conflict),
    state text NOT NULL DEFAULT 'staging' CHECK (state IN ('staging', 'interrupted', 'failed', 'complete')),
    error text,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX stream_intake_recent ON orth_governance.stream_intake_batch (created_at DESC, id);

CREATE TABLE orth_governance.stream_intake_row (
    batch_id text NOT NULL REFERENCES orth_governance.stream_intake_batch (id),
    ordinal integer NOT NULL,
    byte_offset bigint NOT NULL,
    byte_length bigint NOT NULL,
    position jsonb,
    record_key text,
    fields jsonb,
    disposition text NOT NULL CHECK (disposition IN ('imported', 'duplicate', 'missing', 'conflict')),
    reason text,
    prior_batch_id text,
    prior_ordinal integer,
    PRIMARY KEY (batch_id, ordinal),
    FOREIGN KEY (prior_batch_id, prior_ordinal) REFERENCES orth_governance.stream_intake_row (batch_id, ordinal) MATCH FULL
);

CREATE INDEX stream_intake_row_status ON orth_governance.stream_intake_row (batch_id, disposition, ordinal);

CREATE TABLE orth_governance.stream_intake_identity (
    scope_sha256 bytea NOT NULL,
    kind text NOT NULL CHECK (kind IN ('position', 'key')),
    identity_sha256 bytea NOT NULL,
    content_sha256 bytea NOT NULL,
    batch_id text NOT NULL,
    ordinal integer NOT NULL,
    PRIMARY KEY (scope_sha256, kind, identity_sha256),
    FOREIGN KEY (batch_id, ordinal) REFERENCES orth_governance.stream_intake_row (batch_id, ordinal)
        DEFERRABLE INITIALLY DEFERRED
);

CREATE VIEW orth_governance.stream_intake_status AS
SELECT id, source, manifest, records, parser_version, shard, first_ordinal, last_ordinal, next_ordinal, next_offset,
    1 AS source_count, last_ordinal - first_ordinal + 1 AS expected,
    next_ordinal - first_ordinal AS source_rows,
    imported, duplicate, rejected,
    CASE WHEN state = 'complete' THEN last_ordinal + 1 - next_ordinal ELSE 0 END AS missing_tail,
    rejected + CASE WHEN state = 'complete' THEN last_ordinal + 1 - next_ordinal ELSE 0 END AS missing,
    conflict, state, error, created_at, updated_at
FROM orth_governance.stream_intake_batch;

REVOKE ALL ON orth_governance.stream_intake_batch, orth_governance.stream_intake_row,
    orth_governance.stream_intake_identity, orth_governance.stream_intake_status FROM PUBLIC;
GRANT SELECT, INSERT ON orth_governance.stream_intake_batch, orth_governance.stream_intake_row,
    orth_governance.stream_intake_identity TO orth_worker;
GRANT UPDATE (next_ordinal, next_offset, imported, duplicate, rejected, conflict, state, error, updated_at)
    ON orth_governance.stream_intake_batch TO orth_worker;
GRANT SELECT ON orth_governance.stream_intake_status TO orth_worker, orth_governance;
GRANT SELECT ON orth_governance.stream_intake_row TO orth_governance;
