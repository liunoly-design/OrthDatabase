ALTER TABLE orth_governance.monitor_version
    ADD COLUMN reconciliation jsonb CHECK (jsonb_typeof(reconciliation) = 'object');

GRANT UPDATE (reconciliation, parser_version, skill_version) ON orth_governance.monitor_version TO orth_worker;

CREATE TABLE orth_governance.monitor_row_proposal (
    version_id uuid NOT NULL REFERENCES orth_governance.monitor_version (version_id),
    sheet_name text NOT NULL,
    row_number integer NOT NULL CHECK (row_number BETWEEN 5 AND 65536),
    candidate_id text NOT NULL UNIQUE REFERENCES orth_governance.import_candidate (price_id),
    proposal jsonb NOT NULL CHECK (jsonb_typeof(proposal) = 'object'),
    PRIMARY KEY (version_id, sheet_name, row_number)
);

INSERT INTO orth_governance.monitor_row_proposal (version_id, sheet_name, row_number, candidate_id, proposal)
SELECT version_id, 'Sheet1', 5, candidate_id, proposal
FROM orth_governance.monitor_version WHERE candidate_id IS NOT NULL;

ALTER TABLE orth_governance.monitor_version DROP COLUMN candidate_id, DROP COLUMN proposal;
GRANT SELECT, INSERT ON orth_governance.monitor_row_proposal TO orth_governance;
