INSERT INTO orth_catalog.procurement_round (round_id, title, categories)
VALUES ('GH-HD2021-1', '国家组织人工关节集中带量采购（首轮）', ARRAY['人工关节']);

INSERT INTO orth_catalog.procurement_event
    (event_id, round_id, region, event_type, announced_on, effective_from, effective_to,
     summary, price_disclosure, publisher, notice_title, notice_url, notice_location, evidence)
VALUES
    ('gh-hd2021-1-award', 'GH-HD2021-1', NULL, 'official_award', '2021-09-18', NULL, NULL,
     '国家联采办正式公布 115 条企业、产品系统类别与注册人中选结果。各地另行确定执行日。',
     'not_disclosed', '国家组织高值医用耗材联合采购办公室', '关于公布国家组织人工关节集中带量采购中选结果的通知',
     'https://hc.tjmpc.cn:10128/public/show14378.html', '公告正文及内嵌附件',
     '{
       "attachments": [
         {"title":"国家组织人工关节集中带量采购中选结果", "url":"https://hc.tjmpc.cn:10128/public/show14378.html", "location":"公告内嵌表，序号 1–115"}
       ]
     }'),
    ('gh-hd2021-1-hebei-execution', 'GH-HD2021-1', '河北省', 'local_execution', '2022-06-01', '2022-04-30', NULL,
     '河北省医用药品器械集中采购中心公布供应清单。人工关节工作表收录按系统编码列出的中选价格。执行起日见河北省落地实施准备通知。',
     'disclosed', '河北省医用药品器械集中采购中心', '人工关节、人工晶体、吻合器、药物球囊类医用耗材集中带量采购中选供应品种清单',
     'https://ylbzj.hebei.gov.cn/content/2047', 'XLSX 人工关节工作表',
     '{
       "execution_date_location":"河北落地实施准备通知第三节第二项",
       "applicable_price_basis":"具体产品系统每套中选价，含伴随服务费。系统编码、名称和价格取自河北供应清单。首轮采购文件另载不含伴随服务的结算口径。",
       "attachments":[
         {"title":"河北官方中选供应品种清单", "url":"https://ylbzj.hebei.gov.cn/cms/upload/9274f303-3e50-4c22-be4a-c55d89c17119.xlsx", "location":"人工关节工作表 G 列，产品系统编码在 B 列", "sha256":"1cef094c66286fcb1a247a08ec9912f571dab824435e287208e286883fedcd7b"},
         {"title":"河北落地实施准备通知", "url":"https://ylbzj.hebei.gov.cn/content/1958", "location":"第三节第二项，2022-04-30 起执行"}
       ],
       "pricing_unit_source":{"title":"国家组织人工关节集中带量采购文件（GH-HD2021-1）", "url":"https://www.tjmpc.cn/YCWebSiteFile/AttachFile/20210823180950183%28file%29%E5%9B%BD%E5%AE%B6%E7%BB%84%E7%BB%87%E4%BA%BA%E5%B7%A5%E5%85%B3%E8%8A%82%E9%9B%86%E4%B8%AD%E5%B8%A6%E9%87%8F%E9%87%8F%E9%87%87%E8%B4%AD%E6%96%87%E4%BB%B6.pdf", "location":"附件 4-1、4-2 的系统报价公式"}
     }'),
    ('gh-hd2021-1-hunan-execution', 'GH-HD2021-1', '湖南省', 'local_execution', '2022-04-24', '2022-04-28', '2024-05-01',
     '湖南首轮于 2022 年 4 月 28 日执行。执行通知附件公开中选名单，具体价格在省采购平台调整并执行。',
     'not_disclosed', '湖南省医疗保障局、湖南省卫生健康委员会', '关于做好国家组织人工关节集中带量采购中选结果执行工作的通知',
     'https://ybj.hunan.gov.cn/ybj/first113541/firstF/f3113607/202204/t20220424_22745060.html', '湘医保函〔2022〕24号，第一、二节',
     '{
       "attachments":[
         {"title":"附件1 国家组织人工关节集中带量采购中选结果", "url":"https://ybj.hunan.gov.cn/ybj/first113541/firstF/f3113607/202204/22745060/files/ccce75e3a98f4ca9918be1b4b44369fc.docx", "location":"中选名单", "sha256":"5aa632ebf8450a96bceb30a52e2e05aa10db616bebceb9bc8973f1ad3fa428a7"}
       ]
     }'),
    ('gh-hd2021-1-hunan-renewal-2', 'GH-HD2021-1', '湖南省', 'annual_renewal', '2023-05-22', '2023-05-01', '2024-05-01',
     '第二采购年协议采购期为 2023 年 5 月 1 日至 2024 年 4 月 30 日，中选结果统一执行日为 2023 年 5 月 30 日。附件为约定采购量。',
     'not_disclosed', '湖南省医疗保障局', '关于做好国家组织人工关节集中带量采购中选结果第二采购年执行工作的通知',
     'https://ybj.hunan.gov.cn/ybj/first113541/firstF/f3113607/202305/t20230522_29355026.html', '湘医保招采函〔2023〕44号，第一、二节', '{}'),
    ('gh-hd2021-1-shenzhen-renewal-2', 'GH-HD2021-1', '深圳市', 'annual_renewal', '2023-07-20', '2023-08-01', '2024-08-01',
     '深圳首轮第二采购年沿用原中选价。附件 1 发布原轮次系统和部件目录，附件 2 为约定采购量。',
     'disclosed', '深圳市医疗保障局', '关于开展国家组织人工关节集中带量采购第二年采购协议签订工作的通知',
     'https://hsa.sz.gov.cn/gkmlpt/content/10/10729/post_10729511.html', '第二、三节及附件 1',
     '{
       "attachments":[
         {"title":"国家组织人工关节采购目录及编码汇总表 1.13", "url":"https://hsa.sz.gov.cn/attachment/1/1337/1337924/10729511.xlsx", "location":"关节系统采购目录表及部件目录", "sha256":"e3173a4c0bcf7631c395c7f03aeab827b2da5a87c7ece6687b2b3893efafa41c"}
       ]
     }');

CREATE OR REPLACE VIEW orth_catalog.price_v1 AS
SELECT 1 AS contract_version, price_id, record_version, 'published'::text AS record_status,
       supersedes_price_id,
       coalesce(source#>>'{system_award,round_id}', source#>>'{procurement_scope,round_id}', 'GH-HD2024-1') AS round_id,
       amount::text AS amount, 'CNY'::text AS currency, '元/套'::text AS unit,
       '正式中选价'::text AS price_type,
       CASE WHEN source ? 'system_award' THEN 'kit'::text ELSE 'kit_category'::text END AS subject_kind,
       product_system, applicant, NULL::text AS product_spec_id, source#>>'{system_award,system_code}' AS kit_version_id,
       NULL::integer AS pack_quantity, region, NULL::text AS hospital_id,
       to_char(effective_from, 'YYYY-MM-DD') AS effective_from, NULL::text AS effective_to,
       service_fee_basis, source,
       to_char(published_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS published_at
FROM orth_catalog.price_record;

DROP INDEX orth_catalog.price_search_round_group_region;
CREATE INDEX price_search_round_group_region
    ON orth_catalog.price_record
    ((coalesce(source#>>'{system_award,round_id}', source#>>'{procurement_scope,round_id}', 'GH-HD2024-1')), published_group, region, price_id);

CREATE OR REPLACE FUNCTION orth_governance.price_scope_identity(provenance jsonb, include_announced boolean)
RETURNS jsonb
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
    SELECT jsonb_build_array(provenance#>>'{procurement_scope,tier}',
        provenance#>>'{procurement_scope,round_id}', provenance#>>'{procurement_scope,coverage}',
        provenance#>>'{procurement_scope,alliance_name}',
        CASE WHEN include_announced THEN provenance#>>'{procurement_scope,announced_on}' END)
        || CASE WHEN provenance ? 'system_award' THEN jsonb_build_array(
            provenance#>>'{system_award,round_id}', provenance#>>'{system_award,system_code}')
            ELSE '[]'::jsonb END
$$;

-- Public price history contains published facts and official locations only.
CREATE VIEW orth_catalog.price_public_versions_v1 AS
SELECT price_id, record_version, price->>'amount' AS amount, price->>'unit' AS unit,
       to_char(published_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS published_at,
       jsonb_build_object('title', source->>'attachment_title', 'url', source->>'attachment_url',
                          'location', concat_ws(' · ', source->>'sheet_name', source->>'price_cell')) AS attachment
FROM orth_catalog.publication_revision
WHERE source->>'attachment_url' LIKE 'https://%';
REVOKE ALL ON orth_catalog.price_public_versions_v1 FROM PUBLIC;
GRANT SELECT ON orth_catalog.price_public_versions_v1 TO orth_application;
