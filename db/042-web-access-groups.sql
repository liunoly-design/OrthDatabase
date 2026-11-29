CREATE TABLE orth_app.web_access_group (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL UNIQUE CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 60),
    permissions jsonb NOT NULL CHECK (
      permissions ?& ARRAY['catalog', 'procurement', 'policies', 'analysis', 'price_history']
      AND permissions - ARRAY['catalog', 'procurement', 'policies', 'analysis', 'price_history'] = '{}'::jsonb
      AND jsonb_typeof(permissions->'catalog') = 'boolean'
      AND jsonb_typeof(permissions->'procurement') = 'boolean'
      AND jsonb_typeof(permissions->'policies') = 'boolean'
      AND jsonb_typeof(permissions->'analysis') = 'boolean'
      AND jsonb_typeof(permissions->'price_history') = 'boolean'
    ),
    is_default boolean NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX web_access_default_group ON orth_app.web_access_group(is_default) WHERE is_default;
INSERT INTO orth_app.web_access_group (name, permissions, is_default)
VALUES ('默认用户组', '{"catalog":true,"procurement":true,"policies":true,"analysis":true,"price_history":true}', true);

CREATE TABLE orth_app.web_access_membership (
    account_id uuid PRIMARY KEY REFERENCES orth_app.account ON DELETE CASCADE,
    group_id uuid NOT NULL REFERENCES orth_app.web_access_group
);
CREATE TABLE orth_app.web_access_administrator (
    account_id uuid PRIMARY KEY REFERENCES orth_app.account
);
CREATE TABLE orth_app.web_guest_limits (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    page_size integer NOT NULL CHECK (page_size BETWEEN 1 AND 100),
    archive_limit integer NOT NULL CHECK (archive_limit BETWEEN 0 AND 100)
);
INSERT INTO orth_app.web_guest_limits(page_size, archive_limit) VALUES (20, 1);

CREATE TABLE orth_app.web_access_audit (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    actor_id uuid NOT NULL,
    actor_name text NOT NULL,
    action text NOT NULL CHECK (action IN ('group_create', 'group_update', 'group_member', 'guest_limits')),
    target_id uuid,
    before jsonb,
    after jsonb NOT NULL
);

CREATE VIEW orth_app.web_access_account_v1 AS
SELECT a.account_id AS id, a.display_name, g.id AS group_id, g.name AS group_name, g.permissions,
       (administrator.account_id IS NOT NULL) AS admin
FROM orth_app.account AS a
LEFT JOIN orth_app.web_access_membership AS member USING (account_id)
LEFT JOIN orth_app.web_access_administrator AS administrator USING (account_id)
JOIN orth_app.web_access_group AS g ON g.id = member.group_id OR (member.group_id IS NULL AND g.is_default);

REVOKE ALL ON orth_app.web_access_group, orth_app.web_access_membership, orth_app.web_access_administrator,
    orth_app.web_guest_limits, orth_app.web_access_audit, orth_app.web_access_account_v1 FROM PUBLIC;
GRANT SELECT ON orth_app.web_access_group, orth_app.web_guest_limits, orth_app.web_access_audit,
    orth_app.web_access_account_v1 TO orth_application;

-- Re-check the application session in the same transaction as the change and its audit record.
CREATE FUNCTION orth_app.change_web_access(session_digest bytea, change jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    actor_id uuid;
    actor_name text;
    target uuid;
    previous jsonb;
    current_value jsonb;
    operation text := change->>'action';
    selected_group uuid;
    default_group uuid;
BEGIN
    SELECT a.account_id, a.display_name INTO actor_id, actor_name
    FROM orth_app.web_session AS s
    JOIN orth_app.account AS a USING (account_id)
    JOIN orth_app.web_access_administrator AS admin USING (account_id)
    WHERE s.token_digest = session_digest AND s.expires_at > clock_timestamp()
    FOR KEY SHARE OF s, admin;
    IF NOT FOUND THEN
        RETURN '{"status":"forbidden"}';
    END IF;

    CASE operation
    WHEN 'group_create' THEN
        INSERT INTO orth_app.web_access_group AS g (name, permissions)
        VALUES (change->>'name', change->'permissions')
        RETURNING g.id, to_jsonb(g) INTO target, current_value;
    WHEN 'group_update' THEN
        target := (change->>'id')::uuid;
        SELECT to_jsonb(g) INTO previous FROM orth_app.web_access_group AS g WHERE g.id = target FOR UPDATE;
        IF NOT FOUND THEN RETURN '{"status":"not_found"}'; END IF;
        UPDATE orth_app.web_access_group AS g SET name = change->>'name', permissions = change->'permissions'
        WHERE g.id = target RETURNING to_jsonb(g) INTO current_value;
    WHEN 'group_member' THEN
        target := (change->>'id')::uuid;
        selected_group := (change->>'group_id')::uuid;
        PERFORM 1 FROM orth_app.account WHERE account_id = target FOR UPDATE;
        IF NOT FOUND THEN RETURN '{"status":"not_found"}'; END IF;
        PERFORM 1 FROM orth_app.web_access_group WHERE id = selected_group;
        IF NOT FOUND THEN RETURN '{"status":"not_found"}'; END IF;
        SELECT id INTO default_group FROM orth_app.web_access_group WHERE is_default;
        SELECT jsonb_build_object('group_id', group_id, 'name', group_name) INTO previous
        FROM orth_app.web_access_account_v1 WHERE id = target;
        SELECT jsonb_build_object('group_id', id, 'name', name) INTO current_value
        FROM orth_app.web_access_group WHERE id = selected_group;
        IF previous IS DISTINCT FROM current_value THEN
            IF selected_group = default_group THEN
                DELETE FROM orth_app.web_access_membership WHERE account_id = target;
            ELSE
                INSERT INTO orth_app.web_access_membership (account_id, group_id) VALUES (target, selected_group)
                ON CONFLICT (account_id) DO UPDATE SET group_id = excluded.group_id;
            END IF;
        END IF;
    WHEN 'guest_limits' THEN
        SELECT to_jsonb(limits) - 'singleton' INTO previous FROM orth_app.web_guest_limits AS limits FOR UPDATE;
        UPDATE orth_app.web_guest_limits AS limits
        SET page_size = (change->>'page_size')::integer, archive_limit = (change->>'archive_limit')::integer
        RETURNING to_jsonb(limits) - 'singleton' INTO current_value;
    ELSE
        RETURN '{"status":"invalid"}';
    END CASE;

    IF previous IS DISTINCT FROM current_value THEN
        INSERT INTO orth_app.web_access_audit (actor_id, actor_name, action, target_id, before, after)
        VALUES (actor_id, actor_name, operation, target, previous, current_value);
    END IF;
    RETURN jsonb_build_object('status', 'ok', 'value', current_value);
EXCEPTION WHEN unique_violation THEN
    RETURN '{"status":"conflict"}';
END;
$$;

REVOKE ALL ON FUNCTION orth_app.change_web_access(bytea,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orth_app.change_web_access(bytea,jsonb) TO orth_application;
