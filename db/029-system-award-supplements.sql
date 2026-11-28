-- Evidence for a concrete system must identify the same round and system as the published price.
CREATE FUNCTION orth_catalog.check_system_award_supplement() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    published_award jsonb;
BEGIN
    SELECT source->'system_award' INTO published_award
    FROM orth_catalog.price_record
    WHERE price_id = NEW.price_id;
    IF NEW.source->'system_award' IS DISTINCT FROM published_award THEN
        RAISE EXCEPTION 'The system award scope of the supplement differs from the published price'
            USING ERRCODE = '23514', CONSTRAINT = 'system_award_supplement_scope';
    END IF;
    RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION orth_catalog.check_system_award_supplement() FROM PUBLIC;

CREATE TRIGGER check_system_award_supplement BEFORE INSERT ON orth_catalog.publication_revision
FOR EACH ROW WHEN (NEW.operation = 'additional_evidence')
EXECUTE FUNCTION orth_catalog.check_system_award_supplement();
