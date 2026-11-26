CREATE TABLE orth_governance.monitor_version (
    version_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    source_id text NOT NULL,
    notice_sha256 text NOT NULL CHECK (notice_sha256 ~ '^[a-f0-9]{64}$'),
    attachment_url text NOT NULL,
    attachment_sha256 text NOT NULL CHECK (attachment_sha256 ~ '^[a-f0-9]{64}$'),
    first_seen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    parse_status text NOT NULL DEFAULT 'pending' CHECK (parse_status IN ('pending', 'valid', 'invalid')),
    parser_version text NOT NULL,
    skill_version text NOT NULL,
    candidate_id text UNIQUE REFERENCES orth_governance.import_candidate (price_id),
    proposal jsonb,
    acknowledged_at timestamptz,
    acknowledged_by text,
    acknowledgment text,
    UNIQUE (source_id, notice_sha256, attachment_url, attachment_sha256),
    CHECK ((candidate_id IS NULL) = (proposal IS NULL)),
    CHECK ((acknowledged_at IS NULL) = (acknowledged_by IS NULL) AND
        (acknowledged_at IS NULL) = (acknowledgment IS NULL)),
    CHECK (acknowledged_at IS NULL OR candidate_id IS NULL)
);

CREATE TABLE orth_governance.monitor_run (
    run_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    source_id text NOT NULL,
    trigger text NOT NULL CHECK (trigger IN ('weekly', 'manual')),
    requested_by text,
    requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    started_at timestamptz,
    finished_at timestamptz,
    status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
    stage text NOT NULL DEFAULT 'queued' CHECK (stage IN ('queued', 'discovering', 'downloading', 'parsing', 'complete')),
    notice_sha256 text CHECK (notice_sha256 ~ '^[a-f0-9]{64}$'),
    attachment_url text,
    version_id uuid REFERENCES orth_governance.monitor_version (version_id),
    outcome text CHECK (outcome IN ('new_version', 'unchanged', 'known_version')),
    error text,
    CHECK ((trigger = 'manual') = (requested_by IS NOT NULL)),
    CHECK ((status IN ('succeeded', 'failed')) = (finished_at IS NOT NULL)),
    CHECK ((status = 'succeeded') = (outcome IS NOT NULL)),
    CHECK ((status = 'failed') = (error IS NOT NULL))
);

CREATE UNIQUE INDEX monitor_run_active ON orth_governance.monitor_run (source_id)
    WHERE status IN ('queued', 'running');
CREATE INDEX monitor_run_source_history ON orth_governance.monitor_run (source_id, requested_at DESC);
CREATE INDEX monitor_run_version ON orth_governance.monitor_run (version_id);

GRANT SELECT, INSERT (source_id, trigger), UPDATE (started_at, finished_at, status, stage,
    notice_sha256, attachment_url, version_id, outcome, error) ON orth_governance.monitor_run TO orth_worker;
GRANT SELECT, INSERT (source_id, notice_sha256, attachment_url, attachment_sha256,
    parser_version, skill_version), UPDATE (parse_status) ON orth_governance.monitor_version TO orth_worker;
GRANT INSERT (requested_by), UPDATE (requested_by) ON orth_governance.monitor_run TO orth_governance;
GRANT UPDATE (candidate_id, proposal, acknowledged_at, acknowledged_by, acknowledgment) ON orth_governance.monitor_version TO orth_governance;
