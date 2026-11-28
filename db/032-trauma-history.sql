INSERT INTO orth_catalog.procurement_round (round_id, title, categories) VALUES
    ('trauma-henan-alliance-2021', '河南等十二省骨科创伤联盟首轮（GCLH-HD2021-1）', ARRAY['骨科创伤']),
    ('trauma-jjj-3n-2022', '京津冀「3+N」骨科创伤联盟首轮（2022）', ARRAY['骨科创伤']),
    ('LH-HD2023-12', '骨科创伤省际联盟共同接续（LH-HD2023-12）', ARRAY['骨科创伤']),
    ('trauma-jjj-renewal-2026', '京津冀「3+N」骨科创伤接续采购进度（2026）', ARRAY['骨科创伤']);

ALTER TABLE orth_catalog.procurement_event DROP CONSTRAINT procurement_event_event_type_check;
ALTER TABLE orth_catalog.procurement_event ADD CHECK (event_type IN
    ('submission', 'provisional_award', 'official_award', 'annual_renewal', 'local_execution',
     'product_information_maintenance', 'product_information_confirmation', 'product_information_notice',
     'transition', 'catalog_update', 'historical_data_reporting', 'demand_reporting'));

INSERT INTO orth_catalog.procurement_event
    (event_id, round_id, region, event_type, announced_on, effective_from, effective_to,
     summary, price_disclosure, publisher, notice_title, notice_url, notice_location, evidence)
VALUES
    ('trauma-henan-qinghai', 'trauma-henan-alliance-2021', '青海省', 'local_execution', '2022-03-23', '2022-04-01', '2023-04-01',
     '青海执行 GCLH-HD2021-1。成套采购含配套部件，单独使用的普通接骨螺钉和非锁定中空螺钉可按中选价单独采购。', 'disclosed',
     '青海省医疗保障局', '关于执行十二省（区、市）骨科创伤类医用耗材集中带量采购中选结果的通知', 'https://ybj.qinghai.gov.cn/2022-03/23/c_1211618646.htm',
     '青医保局发〔2022〕39号，第二、三节及第五节第（二）项', '{"applicable_price_basis":"单独使用的螺钉含伴随服务。手术消毒费已纳入医疗服务价格。","attachments":[{"title":"附件1 中选后供应产品清单","url":"https://ybj.qinghai.gov.cn/1211618646_16480037156591n.xlsx","location":"中选后供应产品清单 M 列","sha256":"cee7b5ac2278058a46d8caa994e74a91a8caa7c7af23c22fa800d2c8aa0f4569"}]}'),
    ('trauma-jjj-scheme', 'trauma-jjj-3n-2022', NULL, 'submission', '2022-02-09', '2022-02-10', '2022-02-18',
     '京津冀等地区独立开展带量联动、双向选择。采购方案以河南等十二省联盟公布的相应金额为供应上限依据。', 'not_disclosed',
     '天津市医药采购中心', '京津冀「3+N」联盟骨科创伤类医用耗材带量联动采购和使用工作方案', 'https://www.tjmpc.cn/website/home/infoPage?NEWSCOLUMNID=1d597a6a11e546a2bc09e68e3a53bb85&NEWSID=62e4f5a44d8b4114b1646e4abcd6b7a4',
     '采购方式及实施步骤，确定供应价格上限', '{}'),
    ('trauma-jjj-xinjiang', 'trauma-jjj-3n-2022', '新疆维吾尔自治区', 'local_execution', '2022-07-05', '2022-07-01', '2023-07-01',
     '新疆及兵团执行一年。公开附件提供中选产品名单，未披露价格和规格型号。', 'not_disclosed',
     '新疆维吾尔自治区医疗保障局、兵团医疗保障局', '关于做好骨科创伤类医用耗材中选结果落地执行及冠脉扩张球囊和人工晶体类医用耗材使用接续工作的通知', 'https://ylbzj.xinjiang.gov.cn/ylbzj/yphczc/202207/30f94e73c82b4d81bdb58b7e35d3b9b6.shtml',
     '第一、三节和附件1', '{"attachments":[{"title":"附件1 京津冀「3+N」骨科创伤类医用耗材中选结果","url":"https://ylbzj.xinjiang.gov.cn/ylbzj/yphczc/202207/30f94e73c82b4d81bdb58b7e35d3b9b6/files/%E9%99%84%E4%BB%B61%EF%BC%9A%E4%BA%AC%E6%B4%A5%E5%86%80%E2%80%9C3%2BN%E2%80%9D%E9%AA%A8%E7%A7%91%E5%88%9B%E4%BC%A4%E7%B1%BB%E5%8C%BB%E7%94%A8%E8%80%97%E6%9D%90%E4%B8%AD%E9%80%89%E7%BB%93%E6%9E%9C.xlsx","location":"附件2 工作表 A:H","sha256":"41638abe76cd3e5c5bd082eee09dab8dc7d01a030cad082e51eb039514595a09"}]}'),
    ('trauma-renewal-hubei', 'LH-HD2023-12', '湖北省', 'local_execution', '2024-07-17', '2024-08-01', '2026-08-01',
     '鄂药采联办〔2024〕10号同时列出京津冀「3+N」和河南等十二省，明确共同项目编号 LH-HD2023-12。', 'not_disclosed',
     '湖北省药械集中采购部门联席会议办公室', '关于执行京津冀「3+N」联盟 河南等十二省省际联盟骨科创伤类医用耗材集中带量采购中选结果的通知', 'https://hbyxjzcg.cn/work/show24920.html',
     '转发附件1，原通知首页及第二节', '{"applicable_price_basis":"系统结算含产品及伴随服务，主要部件按实际数量和部件中选价格采购。","predecessor_rounds":[{"round_id":"trauma-henan-alliance-2021","title":"河南等十二省骨科创伤联盟首轮","evidence":{"title":"鄂药采联办〔2024〕10号","url":"https://hbyxjzcg.cn/upload/202407/17/202407170933265384.pdf","location":"原通知首页，两个联盟及项目编号","sha256":"a5e5811df7c7caf69e1a99732e1903f29dbf8a68274cd012c46ef0d9b3a91524"}},{"round_id":"trauma-jjj-3n-2022","title":"京津冀「3+N」骨科创伤联盟首轮","evidence":{"title":"鄂药采联办〔2024〕10号","url":"https://hbyxjzcg.cn/upload/202407/17/202407170933265384.pdf","location":"原通知首页，两个联盟及项目编号","sha256":"a5e5811df7c7caf69e1a99732e1903f29dbf8a68274cd012c46ef0d9b3a91524"}}]}'),
    ('trauma-renewal-qinghai', 'LH-HD2023-12', '青海省', 'local_execution', '2024-05-30', '2024-06-05', NULL,
     '青海自 2024 年 6 月 5 日执行，首期原则上一年，可依法延长。附件2 分列部件金额、伴随服务和协议采购量。', 'disclosed',
     '青海省医疗保障局', '关于执行通用介入类、神经外科类等31类医用耗材省际联盟集中带量采购中选结果的通知', 'https://ybj.qinghai.gov.cn/2024-05/30/c_1130154523.htm',
     '青医保局函〔2024〕83号，第一节第（一）项第2款、第二、三节及附件2', '{"applicable_price_basis":"品规表分列中选价、部件价及伴随服务。","attachments":[{"title":"附件2 骨科创伤类医用耗材中选产品供应清单及协议量明细","url":"https://ybj.qinghai.gov.cn/download/202405030/02.xlsx","location":"规格型号表1–3 X:Z 列，产品表 Z:AB 列","sha256":"f721521457b525db8921fbbb94ff827a7bb21da3da595e2679000baa80946c66"}]}'),
    ('trauma-renewal-hunan', 'LH-HD2023-12', '湖南省', 'local_execution', '2024-08-05', '2024-08-25', '2026-08-25',
     '湖南执行两年。附件1 的公开金额对应企业、目录和材质，附件2 为约定采购量。公告未提供逐规格部件金额。', 'disclosed',
     '湖南省医疗保障局', '关于做好省际联盟骨科创伤类医用耗材集中带量采购中选结果执行工作的通知', 'https://ybj.hunan.gov.cn/ybj/first113541/firstF/f3113607/202408/t20240805_33421657.html',
     '湘医保函〔2024〕37号，第二节、第三节及附件', '{"applicable_price_basis":"挂网及结算含伴随服务，主要部件按部件价及实际数量采购。","attachments":[{"title":"附件1 中选清单","url":"https://ybj.hunan.gov.cn/ybj/first113541/firstF/f3113607/202408/33421657/files/77ca9e85d6094dbba86e03438a326d7e.doc","location":"第5列中选价格","sha256":"51908b959245f70a1b45c2a0af33ce39b24e3c9b9d422e9101592e3ad2c7af92"},{"title":"附件2 约定采购量汇总表","url":"https://ybj.hunan.gov.cn/ybj/first113541/firstF/f3113607/202408/33421657/files/ae1ec6d0de1848a48ee0e6a75751e4a6.doc","location":"约定采购量汇总表","sha256":"f513c74b9a7943d11567e16613530b9890c8efa1ccdf02e7bc9eea9c7c213a9f"}]}'),
    ('trauma-renewal-xinjiang', 'LH-HD2023-12', '新疆维吾尔自治区', 'catalog_update', '2024-07-08', NULL, NULL,
     '补充通知将主部件采购调整为按各部件采购。三方协议内主部件中选价格含伴随服务，螺钉及配件按当地招采系统挂网中选价格采购。', 'not_disclosed',
     '新疆维吾尔自治区医疗保障局、兵团医疗保障局', '关于做好省际联盟骨科创伤类医用耗材集中带量采购接续工作的补充通知', 'https://ylbzj.xinjiang.gov.cn/ylbzj/yphczc/202407/77ce8404cabb44aea495958bfbda6bed.shtml',
     '项目编号及第一、二节', '{}'),
    ('trauma-renewal-beijing-reporting', 'trauma-jjj-renewal-2026', '北京市', 'historical_data_reporting', '2026-06-11', '2026-06-10', '2026-06-23',
     '北京组织医疗机构填报 2025 年历史采购单价和数量，具体到注册证和规格型号。医疗机构报送截止 6 月 22 日 17 时，区级审核至 6 月 23 日 12 时。', 'not_disclosed',
     '北京市医疗保障局', '关于开展京津冀「3+N」联盟骨科创伤类医用耗材带量联动接续历史采购数据填报工作的通知', 'https://ybj.beijing.gov.cn/zczxs/2020_hcgga/202606/t20260611_4695864.html',
     '第三、四节', '{}');
INSERT INTO orth_catalog.procurement_event
    (event_id, round_id, region, event_type, announced_on, effective_from, effective_to,
     summary, price_disclosure, publisher, notice_title, notice_url, notice_location)
VALUES
    ('trauma-renewal-sichuan-demand', 'trauma-jjj-renewal-2026', '四川省', 'demand_reporting', '2026-11-09', '2026-11-09', '2026-11-17',
     '四川填报未来一年需求量。机构填报至 11 月 16 日 12 时，各市州医保局审核至当日 17 时。',
     'not_disclosed', '四川省药械招标采购服务中心', '关于开展京津冀「3+N」联盟骨科创伤类医用耗材采购需求量填报工作的通知',
     'https://www.scyxzbcg.cn/detail.html?CatalogId=2&infoId=219743', '川药招〔2026〕239号，第三、四节'),
    ('trauma-renewal-inner-mongolia-demand', 'trauma-jjj-renewal-2026', '内蒙古自治区', 'demand_reporting', '2026-11-09', '2026-11-09', '2026-11-17',
     '内蒙古按天津联采办通知组织填报未来一年需求量，2026 年 11 月 16 日 17 时截止。',
     'not_disclosed', '内蒙古自治区医药采购中心', '关于开展骨科创伤类医用耗材采购需求量填报工作的通知',
     'https://ylbzj.nmg.gov.cn/yycgw/ycw_tzgg/ycw_hc/202611/t20261109_2975444.html', '内药采中心字〔2026〕200号，第三至五节');

INSERT INTO orth_catalog.procurement_event
    (event_id, round_id, region, event_type, announced_on, effective_from, effective_to,
     summary, price_disclosure, publisher, notice_title, notice_url, notice_location, evidence)
VALUES
    ('trauma-jjj-yantai', 'trauma-jjj-3n-2022', '山东省烟台市', 'local_execution', '2023-01-06', '2022-10-12', NULL,
     '烟台 2022 年 10 月 12 日开始执行。官网公布的金额表按目录、材质、企业和产品名称列示，未给独立规格型号及产品标识列。',
     'disclosed', '烟台市医疗保障局', '京津冀「3+N」联盟骨科创伤类医用耗材带量联动采购中选结果表',
     'https://www.yantai.gov.cn/art/2023/1/6/art_43245_3089697.html', '公告首段和 PDF 附件',
     '{"attachments":[{"title":"京津冀「3+N」原中选结果表","url":"https://www.yantai.gov.cn/cms_files/jcms1/web1/site/attach/0/78d03848c2c348bd93848a5b14568da9.pdf","location":"中选价格列","sha256":"2c2f0c5138ce6759d0aab92cf77b1a4324834fb06b3e513ee28f74e8680d6c37"}]}'),
    ('trauma-renewal-chongqing', 'LH-HD2023-12', '重庆市', 'local_execution', '2024-07-23', '2024-08-20', '2026-08-20',
     '重庆市通知列明两个参与联盟及本地两年采购周期。附表金额按一级目录、二级目录、材质及申报企业列示。',
     'disclosed', '重庆市医疗保障局办公室', '关于做好骨科创伤类医用耗材带量采购中选结果执行工作的通知',
     'https://ylbzj.cq.gov.cn/zwgk_535/gstz/202407/t20240723_13395212.html', '公告首段、实施范围、实施日期及内嵌结果表',
     '{"applicable_price_basis":"医疗机构按含伴随服务的中选价格向患者收费。配套工具消毒费由医疗机构承担。"}');
