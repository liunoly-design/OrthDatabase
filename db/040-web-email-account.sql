-- A verified email is an explicit association to the stable application account.
CREATE TABLE orth_app.verified_email (
    email text PRIMARY KEY CHECK (char_length(email) BETWEEN 3 AND 254 AND email = lower(email)),
    account_id uuid NOT NULL UNIQUE REFERENCES orth_app.account ON DELETE CASCADE,
    verified_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    verification_source text NOT NULL DEFAULT 'email_code'
        CHECK (verification_source IN ('email_code', 'reviewed_migration')),
    verification_reference text,
    CHECK ((verification_source = 'email_code' AND verification_reference IS NULL)
        OR (verification_source = 'reviewed_migration' AND char_length(verification_reference) BETWEEN 1 AND 500
            AND verification_reference IS NOT NULL))
);

CREATE TABLE orth_app.email_code (
    id uuid PRIMARY KEY,
    email_digest bytea NOT NULL CHECK (octet_length(email_digest) = 32),
    source_digest bytea NOT NULL CHECK (octet_length(source_digest) = 32),
    intent text NOT NULL CHECK (intent IN ('register', 'login')),
    code_digest bytea NOT NULL CHECK (octet_length(code_digest) = 32),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    delivery text NOT NULL DEFAULT 'pending' CHECK (delivery IN ('pending', 'sent', 'failed')),
    expires_at timestamptz,
    attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    used_at timestamptz,
    CHECK ((delivery = 'sent') = (expires_at IS NOT NULL)),
    CHECK (used_at IS NULL OR delivery = 'sent')
);

CREATE INDEX email_code_email_time ON orth_app.email_code (email_digest, created_at DESC, id DESC);
CREATE INDEX email_code_source_time ON orth_app.email_code (source_digest, created_at);
CREATE INDEX email_code_cleanup ON orth_app.email_code (created_at);

REVOKE ALL ON orth_app.verified_email, orth_app.email_code FROM PUBLIC;
GRANT SELECT (email, account_id), INSERT (email, account_id) ON orth_app.verified_email TO orth_application;
GRANT SELECT, INSERT, UPDATE (delivery, expires_at, attempt_count, used_at), DELETE
    ON orth_app.email_code TO orth_application;
