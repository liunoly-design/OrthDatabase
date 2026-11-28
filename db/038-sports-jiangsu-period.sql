INSERT INTO orth_catalog.procurement_event
    (event_id, round_id, region, event_type, announced_on, effective_from, effective_to,
     summary, price_disclosure, publisher, notice_title, notice_url, notice_location, evidence)
VALUES
    ('sports-jiangsu-2024', 'GH-HD2023-1', '江苏省', 'local_execution', '2024-05-17', '2024-06-01', '2026-06-01',
     '江苏省明确从2024年6月1日零时执行两年。公开附件转发联采办结果和供应清单，按该公告独立核验执行范围。', 'referenced',
     '江苏省医疗保障局', '江苏省医疗保障局关于做好第四批国家组织高值医用耗材集中带量采购结果执行工作的通知',
     'https://ybj.jiangsu.gov.cn/art/2024/5/17/art_74038_11248674.html', '苏医保函〔2024〕81号，第一节第（三）项、第三节第（六）项',
     '{"execution_end_basis":"第一节第（三）项明确自2024年6月1日零时起采购周期两年，据此推算排他止日。","referenced_award_event_id":"sports-national-2023","attachments":[{"title":"联采办中选结果，江苏公开 PDF","url":"https://ybj.jiangsu.gov.cn/module/download/downfile.jsp?classid=0&filename=b6adb4e3bdef4890a8f7efd9529fb617.pdf","location":"第6页起，申报产品类别中选价格列","sha256":"ca0d0b50ea4c266b194a337b37425c3df40211556b1a5de8bca451194774874b"},{"title":"联采办中选产品供应清单，江苏公开 PDF","url":"https://ybj.jiangsu.gov.cn/module/download/downfile.jsp?classid=0&filename=e404e5b449814cf9b734ccbfc720580b.pdf","location":"第10页起，申报产品类别中选价格列","sha256":"6cc64db188d916c94595e13e386fe1db7da0d95921f8f57e1c9e220853404033"}]}');

UPDATE orth_catalog.procurement_event AS supplement
SET effective_to = original.effective_to,
    evidence = supplement.evidence || jsonb_build_object('execution_end_basis',
        '江苏首轮执行通知苏医保函〔2024〕81号第一节第（三）项规定采购周期从2024年6月1日起两年。本增补归原项目。')
FROM orth_catalog.procurement_event AS original
WHERE supplement.event_id = 'sports-jiangsu-supplement-2025' AND original.event_id = 'sports-jiangsu-2024';
