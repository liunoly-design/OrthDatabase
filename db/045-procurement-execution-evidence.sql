-- Reviewed procurement timing and original-source locations for the topic views.
-- Topic-specific timing leaves the legacy price applicability and event dates intact.
INSERT INTO orth_catalog.procurement_event
    (event_id, round_id, region, event_type, announced_on, effective_from, effective_to,
     summary, price_disclosure, publisher, notice_title, notice_url, notice_location, evidence)
VALUES
    ('gh-hd2021-1-submission', 'GH-HD2021-1', NULL, 'submission', '2021-08-23', '2021-09-14', '2021-09-15',
     '人工关节首轮现场接收企业申报材料，截止后公开申报信息。', 'not_disclosed',
     '国家组织高值医用耗材联合采购办公室', '国家组织人工关节集中带量采购文件（GH-HD2021-1）',
     'https://ylbz.gansu.gov.cn/ylbzj/c107125/202108/1786307/files/78560a63120549d7a5b6264120204c36.pdf',
     '正文第24页，第一部分第六、七节', '{"topic_timing":{"start_time":"09:00","deadline_time":"10:00"}}'),
    ('gh-hd2022-1-submission', 'GH-HD2022-1', NULL, 'submission', '2022-09-07', '2022-09-27', '2022-09-28',
     '骨科脊柱首轮接收企业申报材料，9月27日线上开标。', 'not_disclosed',
     '国家组织高值医用耗材联合采购办公室', '国家组织骨科脊柱类耗材集中带量采购文件（GH-HD2022-1）',
     'https://hc.tjmpc.cn:10128/upload/202209/07/202209072042181898.pdf',
     '正文第51页，第一部分第六、七节', '{"topic_timing":{"start_time":"07:30","deadline_time":"09:30"}}'),
    ('trauma-jjj-tianjin-published-award', 'trauma-jjj-3n-2022', NULL, 'official_award', '2022-04-28', NULL, NULL,
     '天津执行通知公开的附件2列出京津冀「3+N」联盟骨科创伤类中选产品、申报企业及注册证，未列价格。各地执行时间分别核对。', 'not_disclosed',
     '天津市落实国家药品集中采购工作小组办公室', '关于落实京津冀「3+N」医药采购联盟人工晶体类、骨科创伤类和吻合器类医用耗材带量联动采购和使用工作的通知',
     'https://www.tjmpc.cn/website/home/infoPage?NEWSCOLUMNID=1d597a6a11e546a2bc09e68e3a53bb85&NEWSID=a91b98cce23b455080b7e1f7a29b2644',
     '津药集采发〔2022〕5号，第二节及附件2（联盟中选结果）', '{}'),
    ('gh-hd2021-1-qinghai-execution', 'GH-HD2021-1', '青海省', 'local_execution', '2022-04-12', '2022-04-20', '2024-04-20',
     '青海省内已填报需求量的医疗机构执行人工关节首轮结果。公开附件为中选名单，具体金额在省医保服务平台挂网。', 'not_disclosed',
     '青海省医疗保障局', '关于执行国家组织人工关节集中带量采购中选结果的通知',
     'https://ybj.qinghai.gov.cn/2022-04/12/c_1211635695.htm',
     '青医保局发〔2022〕50号，第一至三节及第四节第（三）项',
     '{"execution_end_basis":"第三节规定采购周期自执行之日起两年，据此计算不含当日的止日。"}'),
    ('gh-hd2024-1-chongqing-execution', 'GH-HD2024-1', '重庆市', 'local_execution', '2024-11-25', '2024-12-30', '2027-12-30',
     '重庆市公立及军队医疗机构执行接续中选结果，鼓励其他医疗机构参与。官方附件按系统类别列示金额和资格备注。', 'disclosed',
     '重庆市医疗保障局办公室', '关于做好国家组织人工关节集中带量采购协议期满接续采购中选结果执行工作的通知',
     'https://ylbzj.cq.gov.cn/zwgk_535/gstz/202411/t20241125_13830709_wap.html',
     '第一节、正文末段及内嵌中选结果表',
     '{"execution_end_basis":"第一节规定采购周期自执行之日起三年，据此计算不含当日的止日。"}'),
    ('gh-hd2024-1-xinjiang-execution-year1', 'GH-HD2024-1', '新疆维吾尔自治区', 'annual_renewal', '2024-10-30', '2024-11-15', '2025-12-31',
     '参加人工关节报量的兵地公立医疗机构执行接续第一采购年度。通知附件披露中选结果，后续年度适用期另行核验。', 'disclosed',
     '新疆维吾尔自治区医疗保障局、兵团医疗保障局', '关于做好国家组织人工关节期满接续及骨科脊柱类医用耗材下一采购年度中选结果执行工作的通知',
     'https://ylbzj.xinjiang.gov.cn/ylbzj/yphczc/202410/31acfcf497de4910afcec8bf895387e9.shtml',
     '第一、二节及附件1',
     '{"execution_end_basis":"第二节规定本通知执行至2025年12月30日，止日按不含当日的口径登记。"}')
ON CONFLICT DO NOTHING;

UPDATE orth_catalog.procurement_event AS event
SET evidence = event.evidence || supplement.evidence
FROM (VALUES
    ('gh-hd2024-1-submission', '{
        "topic_timing":{"start_time":"08:30","deadline_time":"10:00","start_source":{
            "title":"人工关节集中带量采购协议期满接续采购文件",
            "url":"https://www.nhsa.gov.cn/module/download/downfile.jsp?classid=0&filename=b7cee42cfccc4c8a8a947ee4891606a0.pdf",
            "location":"正文第20页（PDF第22页），第一部分第六、七节"
        }}
    }'::jsonb),
    ('sports-national-submission-2023', '{
        "topic_timing":{"start_time":"08:30","deadline_time":"10:00","start_source":{
            "title":"GH-HD2023-1 采购文件",
            "url":"https://hc.tjmpc.cn:10128/upload/202311/10/202311102350283260.pdf",
            "location":"正文第56–57页，申报材料递交及申报信息公开"
        }}
    }'::jsonb),
    ('gh-hd2021-1-hebei-execution', '{
        "topic_timing":{"start_source":{
            "title":"河北省人工关节集采落地实施准备通知",
            "url":"https://ylbzj.hebei.gov.cn/content/1958",
            "location":"第三节第（二）项"
        }}
    }'::jsonb),
    ('gh-hd2021-1-hunan-renewal-2', '{"topic_timing":{"start_on":"2023-05-30"}}'::jsonb),
    ('gh-hd2022-1-beijing', '{
        "topic_timing":{"start_on":"2023-04-30","end_on_exclusive":"2026-04-30",
            "start_source":{
                "title":"京医保办发〔2023〕5号",
                "url":"https://ybj.beijing.gov.cn/tzgg2022/202304/t20230424_3065587.html",
                "location":"第二节 执行时间和采购周期"
            },
            "end_source":{
                "title":"京医保办发〔2023〕5号",
                "url":"https://ybj.beijing.gov.cn/tzgg2022/202304/t20230424_3065587.html",
                "location":"第二节 执行时间和采购周期"
            }
        }
    }'::jsonb),
    ('sports-beijing-renewal-2025', '{
        "topic_timing":{"start_on":"2024-06-29","end_on_exclusive":"2026-06-29"}
    }'::jsonb),
    ('sports-jiangsu-supplement-2025', '{
        "topic_timing":{"end_source":{
            "title":"苏医保函〔2024〕81号",
            "url":"https://ybj.jiangsu.gov.cn/art/2024/5/17/art_74038_11248674.html",
            "location":"第一节第（三）项"
        }}
    }'::jsonb)
) AS supplement(event_id, evidence)
WHERE event.event_id = supplement.event_id;
