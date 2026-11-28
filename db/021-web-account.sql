ALTER TABLE orth_app.account ADD COLUMN display_name text NOT NULL DEFAULT '应用用户'
    CHECK (char_length(display_name) BETWEEN 1 AND 60);

CREATE TABLE orth_app.web_key (
    account_id uuid PRIMARY KEY REFERENCES orth_app.account ON DELETE CASCADE,
    key_digest bytea NOT NULL UNIQUE CHECK (octet_length(key_digest) = 32)
);

CREATE TABLE orth_app.web_session (
    token_digest bytea PRIMARY KEY CHECK (octet_length(token_digest) = 32),
    account_id uuid NOT NULL REFERENCES orth_app.account ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
);

CREATE INDEX web_session_expiry ON orth_app.web_session (expires_at);
CREATE INDEX web_session_account ON orth_app.web_session (account_id);

REVOKE ALL ON orth_app.web_key, orth_app.web_session FROM PUBLIC;
GRANT SELECT, INSERT ON orth_app.web_key TO orth_application;
GRANT SELECT, INSERT, DELETE ON orth_app.web_session TO orth_application;

-- The stable policy ID outlives a public version. Keep the bookmark when the projection hides it.
CREATE TABLE orth_app.policy_favorite (
    account_id uuid NOT NULL REFERENCES orth_app.account ON DELETE CASCADE,
    policy_id uuid NOT NULL,
    saved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY(account_id, policy_id)
);

CREATE INDEX policy_favorite_page ON orth_app.policy_favorite (account_id, saved_at DESC, policy_id);

REVOKE ALL ON orth_app.policy_favorite FROM PUBLIC;
GRANT SELECT, INSERT, DELETE ON orth_app.policy_favorite TO orth_application;
