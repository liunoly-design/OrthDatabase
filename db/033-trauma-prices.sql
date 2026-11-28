CREATE OR REPLACE VIEW orth_catalog.price_v1 AS
SELECT 1 AS contract_version, price_id, record_version, 'published'::text AS record_status,
       supersedes_price_id,
       CASE WHEN source ? 'spine_award' THEN 'GH-HD2022-1'
            ELSE coalesce(source#>>'{system_award,round_id}', source#>>'{procurement_scope,round_id}', 'GH-HD2024-1') END AS round_id,
       amount::text AS amount, 'CNY'::text AS currency, coalesce(source#>>'{trauma_award,unit}', source#>>'{spine_award,unit}', '元/套') AS unit,
       '正式中选价'::text AS price_type,
       coalesce(source#>>'{spine_award,subject_kind}', CASE WHEN source ? 'trauma_award' THEN 'component'
         WHEN source ? 'system_award' THEN 'kit' ELSE 'kit_category' END) AS subject_kind,
       product_system, applicant, NULL::text AS product_spec_id,
       coalesce(source#>>'{system_award,system_code}', CASE WHEN source#>>'{spine_award,subject_kind}' = 'kit'
         THEN source#>>'{spine_award,subject_code}' END) AS kit_version_id,
       NULL::integer AS pack_quantity, region, NULL::text AS hospital_id,
       to_char(effective_from, 'YYYY-MM-DD') AS effective_from, NULL::text AS effective_to,
       service_fee_basis, source,
       to_char(published_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS published_at
FROM orth_catalog.price_record;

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
            WHEN provenance ? 'trauma_award' THEN jsonb_build_array(
                provenance#>>'{trauma_award,component_code}', provenance#>>'{trauma_award,specification_code}',
                provenance#>>'{trauma_award,specification}', provenance#>>'{trauma_award,model}',
                provenance#>>'{trauma_award,registration}', provenance#>>'{trauma_award,material}',
                provenance#>>'{trauma_award,manufacturer}', provenance#>>'{trauma_award,category}',
                provenance#>>'{trauma_award,unit}')
            WHEN provenance ? 'system_award' THEN jsonb_build_array(
                provenance#>>'{system_award,round_id}', provenance#>>'{system_award,system_code}')
            ELSE '[]'::jsonb
        END
$$;

CREATE OR REPLACE VIEW orth_catalog.catalog_price_v1 AS
SELECT price_id, (to_jsonb(price) - 'published_at') ||
    CASE WHEN subject_kind = 'component' THEN jsonb_build_object(
        'component', jsonb_build_object(
            'namespace', CASE WHEN source ? 'trauma_award' THEN 'trauma-alliance-component' ELSE 'beijing-spine-component' END,
            'value', coalesce(source#>>'{trauma_award,component_code}', source#>>'{spine_award,subject_code}')),
        'evidence', jsonb_build_array(jsonb_build_object(
            'title', source->>'attachment_title', 'url', source->>'attachment_url',
            'notice_url', source->>'notice_url', 'sha256', source->>'sha256',
            'sheet_name', source->>'sheet_name', 'row_number', source->'row_number',
            'cells', CASE
              WHEN source#>>'{procurement_scope,round_id}' = 'LH-HD2023-12' THEN jsonb_build_array('A', 'B', 'C', 'H', 'J', 'K', 'M', 'W', 'X', 'Y', 'Z')
              WHEN source ? 'trauma_award' THEN jsonb_build_array('A', 'B', 'E', 'F', 'H', 'I', 'J', 'K', 'L', 'M')
              ELSE jsonb_build_array('B', 'K', 'L', 'M', 'X', 'AC') END, 'price_cell', source->>'price_cell')))
    ELSE '{}'::jsonb END AS snapshot
FROM orth_catalog.price_v1 AS price
UNION ALL
SELECT price_id, snapshot || '{"contract_version":1,"subject_kind":"component","currency":"CNY"}'::jsonb
FROM orth_catalog.component_price_v1
UNION ALL
SELECT price_id, snapshot || jsonb_build_object('contract_version', 1, 'subject_kind', 'product_spec',
       'currency', 'CNY', 'product_spec_id', spec_id)
FROM orth_catalog.specification_price_v1;

INSERT INTO orth_catalog.procurement_event
    (event_id, round_id, region, event_type, announced_on, effective_from, effective_to,
     summary, price_disclosure, publisher, notice_title, notice_url, notice_location, evidence)
VALUES
    ('trauma-henan-hebei', 'trauma-henan-alliance-2021', '河北省', 'local_execution', '2021-09-30', '2021-11-01', NULL,
     '河北 2021 年 11 月 1 日全面执行。承德市医保局于 2022 年 10 月 10 日公开该轮中选后供应产品清单。',
     'disclosed', '河北省医疗保障局', '河北省医疗保障局关于做好十二省（区、市）骨科创伤类医用耗材集中带量采购中选结果落地实施工作的通知',
     'https://ylbzj.hebei.gov.cn/content/1699', '正文执行时间及承德转列清单',
     '{"execution_date_location":"正文价格调整与执行时间",
       "pricing_unit_source":{"title":"GCLH-HD2021-1 联合带量采购文件","url":"https://ylbzj.hebei.gov.cn/cms/upload/751b3787-5afb-4671-ae70-48a2e81e0c50.pdf","location":"第三部分第五节，最小使用单位"},
       "attachments":[
         {"title":"承德市医保局转载页","url":"https://ylbzj.chengde.gov.cn/art/2022/10/10/art_9055_880132.html","location":"2022 年 10 月 10 日"},
         {"title":"承德市医保局公开的中选后供应产品清单","url":"https://ylbzj.chengde.gov.cn/module/download/downfile.jsp?classid=0&filename=e151b70414d84292a9c420fd673d67ac.xlsx","location":"中选后供应产品清单 M 列","sha256":"28d0ca9c6e95db5edc40a7c2ae0dcff61b952fd8358fee5c5609fdf4e5d536e1"}
       ]}');
