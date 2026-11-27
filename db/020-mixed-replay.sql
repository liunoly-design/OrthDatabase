CREATE TABLE orth_governance.mixed_replay (
    id text PRIMARY KEY CHECK (id ~ '^[a-f0-9]{64}$'),
    mapping_version text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE orth_governance.mixed_replay_source (
    batch_id text NOT NULL REFERENCES orth_governance.mixed_replay (id),
    key text NOT NULL,
    name text NOT NULL,
    sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
    md5 text NOT NULL CHECK (md5 ~ '^[a-f0-9]{32}$'),
    advertised_md5 text CHECK (advertised_md5 ~ '^[a-f0-9]{32}$'),
    version text NOT NULL,
    url text NOT NULL,
    notice text,
    PRIMARY KEY (batch_id, key)
);

CREATE TABLE orth_governance.mixed_replay_row (
    batch_id text NOT NULL,
    ordinal integer NOT NULL CHECK (ordinal > 0),
    source_key text NOT NULL,
    "group" text NOT NULL CHECK ("group" IN ('nhsa', 'nhsa27', 'nmpa', 'national', 'manufacturer', 'file')),
    code text NOT NULL,
    location text NOT NULL,
    row_number integer,
    name text NOT NULL,
    company text NOT NULL,
    category text NOT NULL,
    version text NOT NULL,
    fields jsonb NOT NULL,
    targets jsonb NOT NULL,
    duplicate_of integer,
    PRIMARY KEY (batch_id, ordinal),
    UNIQUE (batch_id, source_key, "group", location, code),
    FOREIGN KEY (batch_id, source_key) REFERENCES orth_governance.mixed_replay_source (batch_id, key),
    FOREIGN KEY (batch_id, duplicate_of) REFERENCES orth_governance.mixed_replay_row (batch_id, ordinal)
);

CREATE INDEX mixed_replay_code ON orth_governance.mixed_replay_row (batch_id, code, ordinal);
CREATE INDEX mixed_replay_group ON orth_governance.mixed_replay_row (batch_id, "group", category, ordinal);

-- A replay never publishes. Resolve formal records using their source identity and original location.
CREATE VIEW orth_governance.mixed_replay_status AS
SELECT r.batch_id, r.ordinal, r.source_key, r."group", r.code, r.location, r.name, r.company, r.category, r.version,
       r.duplicate_of, recognized.value AS recognized,
       CASE WHEN gate.reason IS NOT NULL THEN 'blocked'
            WHEN found.customer_path IS NOT NULL THEN 'published'
            WHEN found.blocking IS TRUE THEN 'blocked'
            WHEN found.target_id IS NOT NULL THEN 'candidate'
            ELSE 'blocked' END AS status,
       CASE WHEN gate.reason IS NULL THEN found.target_id END AS target_id,
       CASE WHEN gate.reason IS NULL THEN found.customer_path END AS customer_path,
       CASE WHEN gate.reason IS NULL THEN found.operator_path END AS operator_path,
       coalesce(gate.reason, found.reason,
        CASE WHEN r."group" = 'national' THEN
          CASE WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(r.targets) t WHERE t->>'field' = '原披露金额')
            THEN '原件含金额，该轮次或表型尚未匹配正式价格候选'
            ELSE '原表未披露金额，保留中选事实，暂无价格落点' END
        ELSE '正式流程尚无可核对的落点；保留原值待核验' END) AS reason
FROM orth_governance.mixed_replay_row r
JOIN orth_governance.mixed_replay_source s ON (s.batch_id, s.key) = (r.batch_id, r.source_key)
CROSS JOIN LATERAL (SELECT jsonb_array_length(r.targets) > 0 AS value) recognized
CROSS JOIN LATERAL (
  SELECT CASE
    WHEN s.advertised_md5 <> s.md5 THEN '公告 MD5 与实收原件不一致，待核验'
    WHEN r.duplicate_of IS NOT NULL THEN '同来源业务键与版本已出现；参照首条原记录'
    WHEN NOT recognized.value THEN '缺少可识别的业务字段或客户落点，保留原值'
  END AS reason
) gate
LEFT JOIN LATERAL (
    SELECT coalesce(c.system_id, b.id::text || '.' || u.ordinal) AS target_id,
           CASE WHEN c.system_id IS NOT NULL AND r."group" = 'nmpa'
                  THEN '/catalog/archive/udi/nmpa/' || c.system_id || '?tab=udi'
                WHEN c.system_id IS NOT NULL AND r."group" = 'manufacturer' AND r.company = u.business->>'registrant'
                  THEN '/catalog/archive/udi/nmpa/' || c.system_id || '?tab=manufacturer' END AS customer_path,
           '/ops/udi#record=' || b.id || '.' || u.ordinal AS operator_path,
           CASE WHEN c.system_id IS NOT NULL AND r."group" = 'nmpa' THEN '药监独立详情已核验发布'
                WHEN c.system_id IS NOT NULL AND r."group" = 'manufacturer' AND r.company = u.business->>'registrant'
                  THEN '已公开同一药监详情中的医疗器械注册人'
                WHEN r."group" = 'manufacturer' THEN '原文企业角色已落治理记录，客户落点待直接证据核验'
                WHEN u.issues <> '[]'::jsonb THEN '正式药监预检存在问题，请核对治理记录'
                WHEN booked.system_id IS NOT NULL THEN '曾核验发布；当前客户档案展示的登记版本不同'
                WHEN b.kind = 'package' THEN '药监包原记录已落治理；待独立详情核验'
                ELSE '独立详情待运营核验' END AS reason,
           u.issues <> '[]'::jsonb OR booked.system_id IS NOT NULL AND c.system_id IS NULL AS blocking
    FROM orth_governance.udi_record u
    JOIN orth_governance.udi_batch b ON b.id = u.batch_id
    LEFT JOIN orth_governance.udi_confirmation booked ON (booked.batch_id, booked.ordinal) = (u.batch_id, u.ordinal)
    LEFT JOIN orth_catalog.udi_v1 c ON c.system_id = booked.system_id AND c.business = u.business
      AND NOT EXISTS (SELECT 1 FROM orth_catalog.code_association_v1 active
        WHERE active.udi_id = booked.system_id AND active.business IS DISTINCT FROM u.business)
    WHERE r."group" IN ('nmpa', 'manufacturer') AND u.business->>'di' = r.code
      AND ((b.archive_sha256 = s.sha256 AND u.location = r.location)
        OR (b.kind = 'detail' AND b.original_url = s.url AND u.business->>'version' = r.version
            AND u.business->>'model_specification' = (SELECT f->>1 FROM jsonb_array_elements(r.fields) f WHERE f->>0 IN ('型号规格', '型号规格/包装规格', 'ggxh') LIMIT 1)
            AND u.business->>'registrant' = r.company
            -- The two approved GB-6 details were retained in both official HTML and official JSON.
            AND (b.sha256 = s.sha256 OR (s.sha256, b.sha256) IN (
              ('7058a321014a0625c3680ba77595ab852b607bf9e85dac817104aabbea3dc20d',
               '2c3c6edb9f5c6481c836aaf182e174d9e6965e3cb8f84ad767981643475da98d'),
              ('fc0d20af73a6adb34383b58a802d2450f05bc470f57fe9a150c88e83f6836b48',
               '9ffa92094f3989cdd587e199d4f2232a536b86681d36bd5908d940fa5583feb8')))
            AND u.business->>'registration' = (SELECT f->>1 FROM jsonb_array_elements(r.fields) f
                WHERE f->>0 IN ('注册证编号', '注册证号', '注册证编号/备案编号', 'zczbhhzbapzbh') LIMIT 1)))
    UNION ALL
    SELECT a.value, CASE WHEN p.price_id IS NOT NULL AND a.disposition NOT IN ('conflict', 'invalid')
                      THEN '/catalog/quotes/' || p.price_id END,
           '/ops/candidates/' || a.value,
           CASE WHEN a.disposition IN ('conflict', 'invalid') THEN coalesce(a.reason, '原表行存在正式治理阻塞')
                WHEN p.price_id IS NOT NULL THEN '该原表行对应的正式价格已发布'
                ELSE coalesce(a.reason, '已登记正式价格候选，待复核发布') END,
           a.disposition IN ('invalid', 'conflict')
    FROM orth_governance.catalog_replay_row a
    JOIN orth_governance.catalog_replay batch ON batch.replay_id = a.replay_id
    JOIN orth_governance.import_candidate candidate ON candidate.price_id = a.value
    LEFT JOIN orth_catalog.publication_revision revision ON revision.candidate_id = candidate.price_id
    LEFT JOIN orth_catalog.price_v1 p ON p.price_id = revision.price_id
    WHERE r."group" = 'national' AND a.sheet_name = '附件中选结果表' AND a.row_number = r.row_number
      AND batch.award_source->>'url' = s.url
      AND (a.disposition IN ('conflict', 'invalid') OR (
        candidate.applicant = r.company AND
        regexp_replace(candidate.product_system, '[[:space:]]', '', 'g') = regexp_replace(r.name, '[[:space:]]', '', 'g') AND
        candidate.amount::text = (SELECT regexp_replace(replace(f->>1, ',', ''), '^([0-9]+)$', '\1.00')
          FROM jsonb_array_elements(r.fields) f
          WHERE f->>0 IN ('申报产品系统类别 中选价格', '中选价格', '中选价格（元）', '中选价格(元)') LIMIT 1)
      ))
      -- The first digest covers the actual result table and the second the original official page.
      AND (batch.award_source->>'sha256' = s.sha256 OR
           (batch.award_source->>'sha256' = '196f5cbee0714cbb95d42a7a0538461135b1e88e535f549169d6cc07e06a0a8e'
             AND s.sha256 = '809a59b4e1679c25f5df226cceba3534d823acf1731d7ab221aed488e7707804'))
    UNION ALL
    SELECT a.value, CASE WHEN verified.value IS NOT NULL
             THEN '/catalog/entities/insurance/' || r.code END,
           CASE WHEN intake.id IS NOT NULL THEN '/ops/nhsa#view=record&kind=history&id=' || intake.id END,
           CASE WHEN verified.value IS NOT NULL THEN '同一原表行的历史医保码已发布'
             ELSE coalesce(a.reason, '历史 27 位原值已落湖北目录；待核品规及已发布历史关系') END,
           a.disposition <> 'pending_review'
    FROM orth_governance.catalog_replay_row a
    LEFT JOIN LATERAL (
      SELECT spec.value
      FROM orth_catalog.catalog_specification_v1 spec
      JOIN orth_catalog.code_association_v1 assoc USING (namespace, value)
      CROSS JOIN LATERAL jsonb_array_elements(spec.snapshot->'identifiers') identifier
      CROSS JOIN LATERAL jsonb_array_elements(identifier->'evidence') evidence
      WHERE spec.value = a.value AND identifier->>'value' = r.code AND identifier->>'scheme' = 'nhsa_27'
        AND identifier->>'via_component' IS NULL AND evidence->>'sha256' = s.sha256
        AND evidence->>'sheet_name' = a.sheet_name AND evidence->>'row_number' = a.row_number::text
      LIMIT 1
    ) verified ON true
    LEFT JOIN LATERAL (
      SELECT b.id || '.' || n.ordinal AS id
      FROM orth_governance.nhsa_batch b
      JOIN orth_governance.nhsa_record n ON n.batch_id = b.id
      WHERE b.sha256 = s.sha256 AND b.kind = 'history' AND n.code = r.code
        AND n.location->>'row' = r.row_number::text AND n.location->>'sheet' = a.sheet_name
      ORDER BY b.confirmation_order DESC NULLS LAST
      LIMIT 1
    ) intake ON true
    WHERE r."group" = 'nhsa27' AND a.replay_id = s.sha256
      AND a.sheet_name = '规格型号表' AND a.row_number = r.row_number AND a.original_cells->>'F' = r.code
    UNION ALL
    SELECT coalesce(classified.target_id, b.id || '.' || n.ordinal), classified.customer_path,
           '/ops/nhsa#view=record&kind=summary&id=' || b.id || '.' || n.ordinal,
           CASE WHEN n.status = 'failed' OR b.status = 'failed' THEN '医保正式预检存在问题，请回查治理记录'
                WHEN classified.target_id IS NOT NULL THEN '此原件行支持当前已公开分类'
                ELSE '原件入医保分类治理，待核定适用范围' END,
           n.status = 'failed' OR b.status = 'failed'
    FROM orth_governance.nhsa_batch b
    JOIN orth_governance.nhsa_record n ON n.batch_id = b.id
    LEFT JOIN LATERAL (
      SELECT 'hc_' || md5(jsonb_build_array('product_spec', release.namespace, release.value)::text) AS target_id,
        '/catalog/archive/product_spec/' || release.namespace || '/' || release.value || '?tab=insurance' AS customer_path
      FROM orth_catalog.catalog_field_current_v1 release
      JOIN orth_catalog.catalog_fact fact ON fact.kind = 'product_spec'
        AND (fact.namespace, fact.value) = (release.namespace, release.value)
        AND md5(fact.snapshot::text) = release.source_revision
      WHERE release.field = 'classification' AND release.source_key = b.id || '.' || n.ordinal
        AND release.business_value->>'aggregate_code' = r.code AND n.status = 'classification' AND b.status = 'confirmed'
        AND release.namespace ~ '^[a-zA-Z0-9_-]+$' AND release.value ~ '^[a-zA-Z0-9_-]+$'
      ORDER BY release.namespace, release.value
      LIMIT 1
    ) classified ON true
    WHERE r."group" = 'nhsa' AND b.kind = 'summary' AND b.sha256 = s.sha256 AND b.version = r.version
      AND n.code = r.code AND r.location = 'PDF 第 ' || (n.location->>'page') || ' 页 · 第 ' || (n.location->>'row') || ' 条'
    UNION ALL
    SELECT v.id::text, CASE WHEN v.state = 'published' THEN '/policies/' || v.policy_id || '/versions/' || v.id END,
           '/ops/policies', CASE WHEN v.state = 'published' THEN '同一原件版本已批准公开'
                ELSE coalesce(v.error, '原件已登记，待转换或审核') END, v.state = 'failed'
    FROM orth_governance.policy_version v
    WHERE r."group" = 'file' AND v.original_sha256 = s.sha256 AND v.version_label = r.version
      AND v.metadata->>'source_url' = s.url AND v.state <> 'withdrawn'
    ORDER BY customer_path NULLS LAST, target_id
    LIMIT 1
) found ON gate.reason IS NULL;

CREATE VIEW orth_governance.mixed_replay_verified_current AS
SELECT DISTINCT r.batch_id, published.snapshot
FROM orth_governance.mixed_replay_row r
JOIN orth_governance.mixed_replay_source s ON (s.batch_id, s.key) = (r.batch_id, r.source_key)
JOIN orth_governance.catalog_replay_row a ON a.replay_id = s.sha256 AND a.row_number = r.row_number
  AND a.sheet_name = '规格型号表' AND a.original_cells->>'F' = r.code
JOIN orth_catalog.catalog_specification_v1 published ON published.value = a.value
  AND published.snapshot#>>'{evidence,sha256}' = s.sha256
WHERE r."group" = 'nhsa27' AND (s.advertised_md5 IS NULL OR s.advertised_md5 = s.md5);

REVOKE ALL ON orth_governance.mixed_replay_verified_current FROM PUBLIC;
GRANT SELECT ON orth_governance.mixed_replay_verified_current TO orth_governance;

REVOKE ALL ON orth_governance.mixed_replay, orth_governance.mixed_replay_source,
    orth_governance.mixed_replay_row, orth_governance.mixed_replay_status FROM PUBLIC;
GRANT SELECT ON orth_governance.mixed_replay TO orth_worker;
GRANT INSERT ON orth_governance.mixed_replay, orth_governance.mixed_replay_source, orth_governance.mixed_replay_row TO orth_worker;
GRANT SELECT ON orth_governance.mixed_replay, orth_governance.mixed_replay_source,
    orth_governance.mixed_replay_row, orth_governance.mixed_replay_status TO orth_governance;
