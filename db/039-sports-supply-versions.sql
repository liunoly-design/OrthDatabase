INSERT INTO orth_catalog.procurement_event
    (event_id, round_id, region, event_type, announced_on, effective_from, effective_to,
     summary, price_disclosure, publisher, notice_title, notice_url, notice_location, evidence)
VALUES
    ('sports-national-supplement-20241203', 'GH-HD2023-1', NULL, 'award_supplement', '2024-12-03', NULL, NULL,
     '联采办公布首轮增补，运动医学附件9行与江苏2025年1月执行的公开扫描件逐格一致。江苏执行日期见省公告。', 'disclosed',
     '国家组织高值医用耗材联合采购办公室', '人工晶体及运动医学类医用耗材集中带量采购增补产品公告',
     'https://hc.tjmpc.cn:10128/public/show14454.html', '正文及申请增补产品清单',
     '{"attachments":[{"title":"申请增补产品清单","url":"https://hc.tjmpc.cn:10128/upload/202412/03/202412032211251346.docxn","location":"表1，H2:H10","sha256":"18bf6ebed3d0432834dec83768d77cca409abf3801adabdb03e19381ef7cc473"}]}'),
    ('sports-national-supplement-20260804', 'GH-HD2023-1', NULL, 'award_supplement', '2026-08-04', NULL, NULL,
     '联采办公布原项目增补，附件披露两行运动医学金额。各地产品执行和供应版本须按地方公开证据核对。', 'disclosed',
     '国家组织高值医用耗材联合采购办公室', '人工晶体及运动医学类医用耗材集中带量采购增补产品公告',
     'https://hc.tjmpc.cn:10128/public/show14546.html', '正文及申请增补产品清单',
     '{"attachments":[{"title":"申请增补产品清单","url":"https://hc.tjmpc.cn:10128/upload/202608/04/202608041800517389.docxn","location":"表1，H3和H5","sha256":"9c03f682789f221150bc5b7bff2ef557b8cbd3e15493d97951d880eb8523653d"}]}'),
    ('sports-national-supplement-20260915', 'GH-HD2023-1', NULL, 'award_supplement', '2026-09-15', NULL, NULL,
     '联采办公布原项目增补，附件披露两行运动医学金额。各地产品执行和供应版本须按地方公开证据核对。', 'disclosed',
     '国家组织高值医用耗材联合采购办公室', '人工晶体及运动医学类医用耗材集中带量采购增补产品公告',
     'https://hc.tjmpc.cn:10128/public/show14557.html', '正文及申请增补产品清单',
     '{"attachments":[{"title":"申请增补产品清单","url":"https://hc.tjmpc.cn:10128/upload/202609/15/202609152011222307.docxn","location":"表1，H2和H3","sha256":"6a7fa72c49364ed893ab25be6aa8449aa48785e19a6461985e0534d84af4f125"}]}');

UPDATE orth_catalog.procurement_event AS local_supplement
SET evidence = jsonb_set(local_supplement.evidence, '{attachments}',
    (local_supplement.evidence->'attachments') || (official.evidence->'attachments'))
FROM orth_catalog.procurement_event AS official
WHERE local_supplement.event_id = 'sports-jiangsu-supplement-2025' AND official.event_id = 'sports-national-supplement-20241203';
