CREATE TABLE orth_app.web_guest_archive (
    guest_digest bytea NOT NULL CHECK (octet_length(guest_digest) = 32),
    archive_key text NOT NULL CHECK (octet_length(archive_key) BETWEEN 1 AND 2500),
    granted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (guest_digest, archive_key)
);
REVOKE ALL ON orth_app.web_guest_archive FROM PUBLIC;

CREATE FUNCTION orth_app.grant_web_guest_archive(guest bytea, target text, equivalent text[], consume boolean)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    IF guest IS NULL OR octet_length(guest) <> 32 OR target IS NULL OR octet_length(target) NOT BETWEEN 1 AND 2500 THEN
        RETURN false;
    END IF;

    -- A waiting request sees the preceding grant before counting slots for the same browser.
    PERFORM pg_advisory_xact_lock(hashtextextended('orth_app.web_guest_archive:' || encode(guest, 'hex'), 0));
    IF EXISTS (SELECT 1 FROM orth_app.web_guest_archive
               WHERE guest_digest = guest AND (archive_key = target OR archive_key = ANY(equivalent))) THEN
        RETURN true;
    END IF;

    IF consume IS NOT TRUE OR (SELECT count(*) FROM orth_app.web_guest_archive WHERE guest_digest = guest) >=
        (SELECT archive_limit FROM orth_app.web_guest_limits WHERE singleton) THEN
        RETURN false;
    END IF;

    INSERT INTO orth_app.web_guest_archive (guest_digest, archive_key) VALUES (guest, target);
    RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION orth_app.grant_web_guest_archive(bytea, text, text[], boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION orth_app.grant_web_guest_archive(bytea, text, text[], boolean) TO orth_application;
