INSERT INTO orth_catalog.procurement_round (round_id, title, categories)
VALUES ('GH-HD2022-1', '国家组织骨科脊柱类耗材集中带量采购（首轮）', ARRAY['骨科脊柱']);

ALTER TABLE orth_catalog.procurement_event DROP CONSTRAINT procurement_event_event_type_check;
ALTER TABLE orth_catalog.procurement_event ADD CHECK (event_type IN
    ('submission', 'provisional_award', 'official_award', 'annual_renewal', 'local_execution',
     'product_information_maintenance', 'product_information_confirmation', 'product_information_notice',
     'transition', 'catalog_update'));

INSERT INTO orth_catalog.procurement_event
    (event_id, round_id, region, event_type, announced_on, effective_from, effective_to,
     summary, price_disclosure, publisher, notice_title, notice_url, notice_location, evidence)
VALUES
    ('gh-hd2022-1-provisional', 'GH-HD2022-1', NULL, 'provisional_award', '2022-09-27', '2022-09-27', '2022-10-01',
     '联采办公示拟中选结果，公示期为 2022 年 9 月 27 日至 30 日。正式公告于 9 月 30 日发布。',
     'not_disclosed', '国家组织高值医用耗材联合采购办公室', '国家组织骨科脊柱类耗材集中带量采购拟中选结果公示',
     'https://hc.tjmpc.cn:10128/public/show14402.html', '公告正文及拟中选表',
     '{"attachments":[{"title":"拟中选结果原表","url":"https://hc.tjmpc.cn:10128/public/show14402.html","location":"内嵌拟中选表 F 列","sha256":"7381809f9e31c2361a686e26ffa9c6c24cee0b996cd1e7342d50d52352eb9804"}]}'),
    ('gh-hd2022-1-award', 'GH-HD2022-1', NULL, 'official_award', '2022-09-30', NULL, NULL,
     '联采办公布 520 条有金额的正式结果，覆盖 14 个产品系统类别。执行日期由各地确定。表中括注保留缺少的部件或骨水泥包装规格。',
     'disclosed', '国家组织高值医用耗材联合采购办公室', '关于公布国家组织骨科脊柱类耗材集中带量采购中选结果的通知',
     'https://hc.tjmpc.cn:10128/public/show14403.html', '公告内嵌正式结果附件',
     '{
       "applicable_price_basis":"竞价产品系统金额按申报企业、系统类别、竞价单元及原表缺项理解，含伴随服务费。骨水泥以原文重量按包计价，无伴随服务费。",
       "attachments":[{"title":"国家组织骨科脊柱类耗材集中带量采购中选结果","url":"https://hc.tjmpc.cn:10128/public/show14403.html","location":"内嵌正式表 F2:F521，序号 1–520","sha256":"4667eeb5dbfbba906d48f1ebf726d6337bed0a16e97eae2caee733e1b1869e0f"}],
       "pricing_unit_source":{"title":"国家组织骨科脊柱类耗材集中带量采购文件（GH-HD2022-1）","url":"https://hc.tjmpc.cn:10128/upload/202209/07/202209072042181898.pdf","location":"第 56–58 页（申报价格及中选价格），附件 4","sha256":"367e2287d42ab7fa9d48e497c2654ee7bfe562813a77ac9d31e151d4dee78462"}
     }'),
    ('gh-hd2022-1-beijing', 'GH-HD2022-1', '北京市', 'local_execution', '2023-04-24', '2023-04-24', NULL,
     '4 月 24 日调价并开通网上采购及组套功能，4 月 30 日全面执行。价格记录起日采用可网上采购日期。适用于北京市参与集采的医疗机构。',
     'disclosed', '北京市医药集中采购服务中心', '关于开通骨科脊柱类耗材中选产品组套采购功能模块的通知',
     'https://ybj.beijing.gov.cn/zczxs/2020_hcgga/202304/t20230424_3065588.html', '第一、二节及附件 1、2',
     '{
       "execution_date_location":"京医保办发〔2023〕5 号第一节及组套采购模块公告",
       "applicable_price_basis":"附件 1 的 H 与 I 分别为含、不含伴随服务的竞价组套报价。附件 2 的 M 为部件价，服务费在组套结算时另加至任一必选部件。骨水泥包装单位和重量从附件 2 取值。",
       "attachments":[
         {"title":"附件1 骨科脊柱类耗材集中带量采购中选产品目录","url":"https://ybj.beijing.gov.cn/zczxs/2020_hcgga/202304/P020230424534360026651.xlsx","location":"中选组套工作表 H、I 列，系统编码 A 列","sha256":"a903e744db0081d61be9439da99fb4c1da1561a1f84786ed27bb4f61589a2286"},
         {"title":"附件2 骨科脊柱类耗材集中带量采购中选部件目录","url":"https://ybj.beijing.gov.cn/zczxs/2020_hcgga/202304/P020230424534360166668.xlsx","location":"中选部件工作表 M 列，部件标识 K 列，中选状态 AC 列","sha256":"48ede20cc299c750e0aa3167dadcb39513492bc0adc47cf109d2847779cc954a"},
         {"title":"北京市医疗保障局关于做好国家组织骨科脊柱类耗材集中带量采购结果执行工作的通知","url":"https://ybj.beijing.gov.cn/tzgg2022/202304/t20230424_3065587.html","location":"京医保办发〔2023〕5 号，第一节"}
       ]
     }'),
    ('gh-hd2022-1-tibet', 'GH-HD2022-1', '西藏自治区', 'local_execution', '2023-05-10', '2023-05-20', NULL,
     '2023 年 5 月 20 日全区统一执行。附件 1 转列首轮国家竞价结果。附件 3、4 为非中选挂网高线。',
     'referenced', '西藏自治区医疗保障局', '关于做好国家组织骨科脊柱类耗材集中带量采购结果执行工作的通知',
     'https://ggfw.ylbzj.xizang.gov.cn/webPortal/detail.html?CatalogId=2&infoId=318523', '第二节及附件 1',
     '{
       "referenced_award_event_id":"gh-hd2022-1-award",
       "attachments":[{"title":"附件1 国家组织骨科脊柱类耗材集中带量采购中选结果","url":"https://ggfw.ylbzj.xizang.gov.cn/group24/M00/03/85/rBoV72RbUpOAALiJAACEZA6lpfI71.xlsx","location":"附件1 工作表 F 列，带续行","sha256":"86e5ceccc7bc8ce144147ad8d2f6c50cb2857982ac84f266d4fc91ea1f3b12f8"}]
     }'),
    ('gh-hd2022-1-beijing-renewal', 'GH-HD2022-1', '北京市', 'annual_renewal', '2025-09-29', NULL, NULL,
     '原轮次采购周期内续签。网上签订窗口为 2025 年 9 月 30 日至 10 月 21 日。通知沿用原中选范围。',
     'not_disclosed', '北京市医药集中采购服务中心', '关于开展国家组织骨科脊柱类、人工关节类及省际联盟组织输注泵类、冠脉血管内超声诊断导管类医用耗材集中带量采购网上续签协议等工作的通知',
     'https://ybj.beijing.gov.cn/zczxs/2020_hcgga/202509/t20250929_4214139.html', '第一、三、四节', '{}'),
    ('gh-hd2022-1-inner-mongolia-transition', 'GH-HD2022-1', '内蒙古自治区', 'transition', '2026-06-25', NULL, NULL,
     '脊柱类医用耗材进入过渡采购，沿用原中选结果至接续采购中选结果执行。',
     'not_disclosed', '内蒙古自治区医药采购中心', '关于开展省际联盟集中带量采购协议期满医用耗材接续续约及过渡期采购工作的通知',
     'https://ylbzj.nmg.gov.cn/yycgw/ycw_tzgg/ycw_hc/202606/t20260625_2920606.html', '第一节第三项、第二节第二项', '{}'),
    ('gh-hd2022-1-jilin-update', 'GH-HD2022-1', '吉林省', 'catalog_update', '2026-09-03', '2026-09-03', NULL,
     '吉林执行原轮次最新产品清单。逐项清单须在吉林招采系统查看，公开公告未提供可回查的价格附件。',
     'not_disclosed', '吉林省公共资源交易中心', '关于执行国家组织骨科脊柱类耗材集中带量采购相关产品最新清单的通知',
     'https://www.ggzyzx.jl.gov.cn/jyxx/yxcg/hc/202609/t20260903_3667875.html', '公告正文', '{}');

CREATE OR REPLACE VIEW orth_catalog.price_v1 AS
SELECT 1 AS contract_version, price_id, record_version, 'published'::text AS record_status,
       supersedes_price_id,
       CASE WHEN source ? 'spine_award' THEN 'GH-HD2022-1'
            ELSE coalesce(source#>>'{system_award,round_id}', source#>>'{procurement_scope,round_id}', 'GH-HD2024-1') END AS round_id,
       amount::text AS amount, 'CNY'::text AS currency, coalesce(source#>>'{spine_award,unit}', '元/套') AS unit,
       '正式中选价'::text AS price_type,
       coalesce(source#>>'{spine_award,subject_kind}', CASE WHEN source ? 'system_award' THEN 'kit' ELSE 'kit_category' END) AS subject_kind,
       product_system, applicant, NULL::text AS product_spec_id,
       coalesce(source#>>'{system_award,system_code}', CASE WHEN source#>>'{spine_award,subject_kind}' = 'kit'
         THEN source#>>'{spine_award,subject_code}' END) AS kit_version_id,
       NULL::integer AS pack_quantity, region, NULL::text AS hospital_id,
       to_char(effective_from, 'YYYY-MM-DD') AS effective_from, NULL::text AS effective_to,
       service_fee_basis, source,
       to_char(published_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS published_at
FROM orth_catalog.price_record;

-- Match the published round projection so filtered queries remain indexed.
DROP INDEX orth_catalog.price_search_round_group_region;
CREATE INDEX price_search_round_group_region
    ON orth_catalog.price_record
    ((CASE WHEN source ? 'spine_award' THEN 'GH-HD2022-1'
       ELSE coalesce(source#>>'{system_award,round_id}', source#>>'{procurement_scope,round_id}', 'GH-HD2024-1') END),
     published_group, region, price_id);

CREATE OR REPLACE FUNCTION orth_governance.price_scope_identity(provenance jsonb, include_announced boolean)
RETURNS jsonb
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $$
    SELECT jsonb_build_array(provenance#>>'{procurement_scope,tier}',
        provenance#>>'{procurement_scope,round_id}', provenance#>>'{procurement_scope,coverage}',
        provenance#>>'{procurement_scope,alliance_name}',
        CASE WHEN include_announced THEN provenance#>>'{procurement_scope,announced_on}' END)
        || CASE
            WHEN provenance ? 'spine_award' THEN jsonb_build_array(
                'GH-HD2022-1', provenance#>>'{spine_award,subject_kind}', provenance#>>'{spine_award,subject_code}',
                provenance#>>'{spine_award,parent_system_code}', provenance#>>'{spine_award,bidding_group}',
                provenance#>>'{spine_award,qualification}', provenance#>>'{spine_award,unit}')
            WHEN provenance ? 'system_award' THEN jsonb_build_array(
                provenance#>>'{system_award,round_id}', provenance#>>'{system_award,system_code}')
            ELSE '[]'::jsonb
        END
$$;

CREATE OR REPLACE FUNCTION orth_catalog.set_published_price_group()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    SELECT coalesce(candidate.source#>>'{spine_award,bidding_group}',
        orth_catalog.hunan_joint_group(candidate.original_rows, candidate.source)) INTO NEW.published_group
    FROM orth_governance.import_candidate AS candidate
    WHERE candidate.price_id = NEW.origin_candidate_id;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE VIEW orth_catalog.catalog_price_v1 AS
SELECT price_id, (to_jsonb(price) - 'published_at') ||
    CASE WHEN subject_kind = 'component' THEN jsonb_build_object(
        'component', jsonb_build_object(
            'namespace', 'beijing-spine-component', 'value', source#>>'{spine_award,subject_code}'),
        'evidence', jsonb_build_array(jsonb_build_object(
            'title', source->>'attachment_title', 'url', source->>'attachment_url',
            'notice_url', source->>'notice_url', 'sha256', source->>'sha256',
            'sheet_name', source->>'sheet_name', 'row_number', source->'row_number',
            'cells', jsonb_build_array('B', 'K', 'L', 'M', 'X', 'AC'), 'price_cell', source->>'price_cell')))
    ELSE '{}'::jsonb END AS snapshot
FROM orth_catalog.price_v1 AS price
UNION ALL
SELECT price_id, snapshot || '{"contract_version":1,"subject_kind":"component","currency":"CNY"}'::jsonb
FROM orth_catalog.component_price_v1
UNION ALL
SELECT price_id, snapshot || jsonb_build_object('contract_version', 1, 'subject_kind', 'product_spec',
       'currency', 'CNY', 'product_spec_id', spec_id)
FROM orth_catalog.specification_price_v1;
