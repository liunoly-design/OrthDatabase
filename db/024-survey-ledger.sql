CREATE TABLE orth_governance.survey_task (
    province_code text NOT NULL CHECK (province_code ~ '^[0-9]{2}$'),
    province_name text NOT NULL,
    round_id text NOT NULL,
    round_title text NOT NULL,
    PRIMARY KEY (province_code, round_id)
);

-- The task grid expresses survey scope only. It contains no findings or eligibility claims.
INSERT INTO orth_governance.survey_task
SELECT province_code, province_name, round_id, round_title
FROM (VALUES
    ('11', '北京市'), ('12', '天津市'), ('13', '河北省'), ('14', '山西省'), ('15', '内蒙古自治区'),
    ('21', '辽宁省'), ('22', '吉林省'), ('23', '黑龙江省'),
    ('31', '上海市'), ('32', '江苏省'), ('33', '浙江省'), ('34', '安徽省'), ('35', '福建省'),
    ('36', '江西省'), ('37', '山东省'),
    ('41', '河南省'), ('42', '湖北省'), ('43', '湖南省'), ('44', '广东省'), ('45', '广西壮族自治区'),
    ('46', '海南省'), ('50', '重庆市'), ('51', '四川省'), ('52', '贵州省'), ('53', '云南省'), ('54', '西藏自治区'),
    ('61', '陕西省'), ('62', '甘肃省'), ('63', '青海省'), ('64', '宁夏回族自治区'), ('65', '新疆维吾尔自治区'),
    ('71', '台湾省'), ('81', '香港特别行政区'), ('82', '澳门特别行政区')
) AS provinces(province_code, province_name)
CROSS JOIN (VALUES
    ('national-joint-2021', '人工关节国采首轮（2021）'),
    ('GH-HD2024-1', '人工关节集中带量采购协议期满接续采购'),
    ('national-spine-2022', '骨科脊柱国采首轮（2022）'),
    ('trauma-henan-alliance-2021', '骨科创伤河南十二省联盟（2021）'),
    ('trauma-jjj-3n-2022', '骨科创伤京津冀「3+N」联盟（2022）'),
    ('trauma-interprovincial-renewal-2024', '骨科创伤省际联盟接续（2024）'),
    ('national-sports-2023', '国家组织人工晶体类及运动医学类医用耗材集中带量采购（2023）'),
    ('national-spine-lens-sports-renewal-2026', '国家组织骨科脊柱类、人工晶体类及运动医学类医用耗材集中带量采购接续采购')
) AS rounds(round_id, round_title);

CREATE TABLE orth_governance.survey_check (
    check_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    province_code text NOT NULL,
    round_id text NOT NULL,
    checked_at timestamptz NOT NULL,
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    recorded_by text NOT NULL,
    source_url text NOT NULL,
    source_title text NOT NULL,
    outcome text NOT NULL CHECK (outcome IN ('found', 'no_public_material', 'access_restricted', 'needs_follow_up')),
    summary text NOT NULL,
    evidence jsonb NOT NULL CHECK (jsonb_typeof(evidence) = 'array'),
    monitor_run_id uuid REFERENCES orth_governance.monitor_run (run_id),
    CHECK (outcome <> 'found' OR jsonb_array_length(evidence) > 0 OR monitor_run_id IS NOT NULL),
    FOREIGN KEY (province_code, round_id) REFERENCES orth_governance.survey_task (province_code, round_id),
    UNIQUE (province_code, round_id, check_id)
);
CREATE INDEX survey_check_latest ON orth_governance.survey_check
    (province_code, round_id, checked_at DESC, recorded_at DESC, check_id DESC);

CREATE TABLE orth_governance.survey_lead (
    lead_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    province_code text NOT NULL,
    round_id text NOT NULL,
    check_id uuid NOT NULL,
    scope_type text NOT NULL CHECK (scope_type IN ('city', 'county', 'hospital')),
    scope_name text NOT NULL,
    evidence jsonb NOT NULL CHECK (jsonb_typeof(evidence) = 'object'),
    recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    recorded_by text NOT NULL,
    FOREIGN KEY (province_code, round_id, check_id)
        REFERENCES orth_governance.survey_check (province_code, round_id, check_id)
);
CREATE INDEX survey_lead_task ON orth_governance.survey_lead
    (province_code, round_id, recorded_at DESC, lead_id DESC);

CREATE VIEW orth_governance.survey_task_status AS
SELECT task.*,
    CASE WHEN latest.check_id IS NULL THEN 'unverified'
         WHEN latest.outcome IN ('found', 'no_public_material') THEN 'verified'
         ELSE 'gap' END AS status,
    to_jsonb(latest) AS latest_check
FROM orth_governance.survey_task AS task
LEFT JOIN LATERAL (
    SELECT checked.*, run.version_id AS monitor_version_id, run.notice_sha256 AS monitor_notice_sha256
    FROM orth_governance.survey_check AS checked
    LEFT JOIN orth_governance.monitor_run AS run ON run.run_id = checked.monitor_run_id
    WHERE (checked.province_code, checked.round_id) = (task.province_code, task.round_id)
    ORDER BY checked.checked_at DESC, checked.recorded_at DESC, checked.check_id DESC LIMIT 1
) AS latest ON true;

GRANT SELECT ON orth_governance.survey_task, orth_governance.survey_task_status TO orth_governance;
GRANT SELECT, INSERT ON orth_governance.survey_check, orth_governance.survey_lead TO orth_governance;
