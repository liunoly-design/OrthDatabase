ALTER TABLE orth_catalog.procurement_event DROP CONSTRAINT procurement_event_event_type_check;
ALTER TABLE orth_catalog.procurement_event ADD CHECK (event_type IN
    ('submission', 'provisional_award', 'official_award', 'annual_renewal', 'local_execution',
     'product_information_maintenance', 'product_information_confirmation', 'product_information_notice',
     'transition', 'catalog_update', 'historical_data_reporting', 'demand_reporting', 'award_supplement', 'agreement_signing'));

INSERT INTO orth_catalog.procurement_event
    (event_id, round_id, region, event_type, announced_on, effective_from, effective_to,
     summary, price_disclosure, publisher, notice_title, notice_url, notice_location, evidence)
VALUES
    ('sports-national-submission-2023', 'GH-HD2023-1', NULL, 'submission', '2023-11-10', '2023-11-30', '2023-12-01',
     '联采办公布采购文件，2023年11月30日8:30开始接收现场申报。采购文件另列竞价和计价规则。', 'not_disclosed',
     '国家组织高值医用耗材联合采购办公室', '国家组织人工晶体类及运动医学类医用耗材集中带量采购公告（第2号）',
     'https://hc.tjmpc.cn:10128/public/show14420.html', '正文、采购文件第59–60页',
     '{"attachments":[{"title":"GH-HD2023-1 采购文件","url":"https://hc.tjmpc.cn:10128/upload/202311/10/202311102350283260.pdf","location":"第59–60页申报，第63页申报价格服务费用，第67–70页计价规则","sha256":"10a070f43111f0b852b32a869d06f275324a4c4477928b6d7c4dedc0e0a3208b"}]}'),
    ('sports-national-provisional-2023', 'GH-HD2023-1', NULL, 'provisional_award', '2023-11-30', '2023-11-30', '2023-12-05',
     '拟中选公示持续至2023年12月4日。公告内嵌拟中选表，正式中选价以12月13日正式结果核对。', 'not_disclosed',
     '国家组织高值医用耗材联合采购办公室', '国家组织人工晶体类及运动医学类医用耗材集中带量采购拟中选结果公示',
     'https://hc.tjmpc.cn:10128/public/show14423.html', '公示时间、正文内嵌结果表', '{}'),
    ('sports-national-signing-2024', 'GH-HD2023-1', NULL, 'agreement_signing', '2024-03-29', '2024-04-01', '2024-04-13',
     '4月1日至8日查看协议采购量，4月1日至12日网上签订三方协议。各地安排辖区医疗机构签约。', 'not_disclosed',
     '国家组织高值医用耗材联合采购办公室', '关于开展国家组织人工晶体类及运动医学类医用耗材集中带量采购中选产品三方协议签订工作的通知',
     'https://hc.tjmpc.cn:10128/public/show14432.html', '第二节工作安排', '{}');
