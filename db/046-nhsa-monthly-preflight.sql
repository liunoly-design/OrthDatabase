-- Reclassify existing paired blanks from the stored cells, preserving IDs and unrelated issues.
WITH mapped AS (
    SELECT b.id,
           (min(c.position) FILTER (WHERE c.field->>'target' = 'generic_name') - 1)::integer AS name_cell,
           (min(c.position) FILTER (WHERE c.field->>'target' = 'generic_code') - 1)::integer AS number_cell
    FROM orth_governance.nhsa_batch b
    CROSS JOIN LATERAL jsonb_array_elements(b.columns) WITH ORDINALITY AS c(field, position)
    WHERE b.kind = 'summary' AND b.mapping = 'nhsa.public-classification/1'
      AND c.field->>'issue' IS NULL
    GROUP BY b.id
    HAVING count(*) FILTER (WHERE c.field->>'target' = 'generic_name') = 1
       AND count(*) FILTER (WHERE c.field->>'target' = 'generic_code') = 1
),
reclassified AS (
    UPDATE orth_governance.nhsa_record r
    SET issues = r.issues - ARRAY['缺失名称', '医保通用名编号缺失或格式异常'],
        status = CASE
            WHEN r.issues - ARRAY['缺失名称', '医保通用名编号缺失或格式异常',
                '公告 MD5 与实收文件不一致，候选待核', '未登记公告 MD5，候选待核'] <> '[]' THEN 'failed'
            WHEN b.md5 IS DISTINCT FROM b.expected_md5 THEN 'file_pending'
            ELSE 'classification'
        END
    FROM mapped m JOIN orth_governance.nhsa_batch b ON b.id = m.id
    WHERE r.batch_id = m.id AND r.status = 'failed'
      AND r.issues ?& ARRAY['缺失名称', '医保通用名编号缺失或格式异常']
      AND r.raw->m.name_cell = 'null'::jsonb AND r.raw->m.number_cell = 'null'::jsonb
    RETURNING r.batch_id, r.status
),
resolved AS (
    SELECT batch_id, count(*) FILTER (WHERE status <> 'failed')::integer AS recovered
    FROM reclassified GROUP BY batch_id
)
UPDATE orth_governance.nhsa_batch b
SET failed = b.failed - coalesce(resolved.recovered, 0), mapping = 'nhsa.public-classification/2'
FROM mapped LEFT JOIN resolved ON mapped.id = resolved.batch_id
WHERE b.id = mapped.id;

GRANT UPDATE (mapping) ON orth_governance.nhsa_batch TO orth_governance;

CREATE TABLE orth_governance.nhsa_checksum_readback (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    batch_id uuid NOT NULL REFERENCES orth_governance.nhsa_batch(id),
    operator_name text NOT NULL,
    read_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    byte_size integer NOT NULL CHECK (byte_size > 0),
    md5 text NOT NULL CHECK (md5 ~ '^[0-9a-f]{32}$'),
    sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$')
);
CREATE INDEX nhsa_checksum_readback_batch ON orth_governance.nhsa_checksum_readback (batch_id, id);

CREATE TABLE orth_governance.nhsa_checksum_review (
    batch_id uuid PRIMARY KEY REFERENCES orth_governance.nhsa_batch(id),
    disposition text NOT NULL CHECK (disposition IN ('archive_only', 'official_correction')),
    reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 1000),
    operator_name text NOT NULL,
    reviewed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Independently maintained announcement checksums can authorize intake confirmation.
-- The publication view keeps its original checksum and field requirements.
CREATE VIEW orth_governance.nhsa_notice_correction_v1 AS
SELECT b.id
FROM orth_governance.nhsa_batch b
JOIN orth_catalog.catalog_field_pdf_source s
  ON (s.version, s.notice_url, s.original_url, s.md5) = (b.version, b.notice_url, b.original_url, b.md5)
WHERE b.kind = 'summary' AND b.md5 IS DISTINCT FROM b.expected_md5;

REVOKE ALL ON orth_governance.nhsa_checksum_readback, orth_governance.nhsa_checksum_review,
    orth_governance.nhsa_notice_correction_v1 FROM PUBLIC;
GRANT SELECT, INSERT ON orth_governance.nhsa_checksum_readback, orth_governance.nhsa_checksum_review TO orth_governance;
GRANT SELECT ON orth_governance.nhsa_notice_correction_v1 TO orth_governance;
