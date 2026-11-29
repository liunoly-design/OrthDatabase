-- An official correction remains a successor after later in-place changes to its metadata.
CREATE OR REPLACE VIEW orth_catalog.official_price_correction_v1 AS
SELECT revision.price_id
FROM orth_catalog.publication_revision AS revision
JOIN orth_catalog.price_record AS current
  ON current.price_id = revision.price_id AND current.origin_candidate_id = revision.candidate_id
WHERE revision.operation = 'official_correction' AND current.supersedes_price_id IS NOT NULL;

-- Fujian's notice requires the local attachment to verify award eligibility.
UPDATE orth_catalog.procurement_event
SET evidence = evidence || '{"object_eligibility":"local_award_list"}'
WHERE event_id = 'gh-hd2024-1-fujian-execution';
