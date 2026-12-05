CREATE TABLE orth_app.mini_wechat_identity (
    app_id text NOT NULL,
    open_id_digest bytea NOT NULL CHECK (octet_length(open_id_digest) = 32),
    account_id uuid NOT NULL REFERENCES orth_app.verified_email (account_id) ON DELETE CASCADE,
    PRIMARY KEY (app_id, open_id_digest),
    UNIQUE (app_id, account_id)
);

CREATE TABLE orth_app.mini_binding_code (
    web_session_digest bytea PRIMARY KEY REFERENCES orth_app.web_session (token_digest) ON DELETE CASCADE,
    code_digest bytea NOT NULL UNIQUE CHECK (octet_length(code_digest) = 32),
    app_id text NOT NULL,
    expires_at timestamptz NOT NULL
);

CREATE TABLE orth_app.mini_session (
    token_digest bytea PRIMARY KEY CHECK (octet_length(token_digest) = 32),
    app_id text NOT NULL,
    open_id_digest bytea NOT NULL,
    expires_at timestamptz NOT NULL,
    FOREIGN KEY (app_id, open_id_digest) REFERENCES orth_app.mini_wechat_identity ON DELETE CASCADE
);
CREATE INDEX mini_session_expiry ON orth_app.mini_session (expires_at);
CREATE INDEX mini_session_identity ON orth_app.mini_session (app_id, open_id_digest);

REVOKE ALL ON orth_app.mini_wechat_identity, orth_app.mini_binding_code, orth_app.mini_session FROM PUBLIC;
GRANT SELECT, INSERT ON orth_app.mini_wechat_identity TO orth_application;
GRANT SELECT, INSERT, UPDATE (code_digest, app_id, expires_at), DELETE ON orth_app.mini_binding_code TO orth_application;
GRANT SELECT, INSERT, DELETE ON orth_app.mini_session TO orth_application;
