INSERT INTO orth_catalog.procurement_round (round_id, title, categories) VALUES
    ('GH-HD2023-1', '国家组织人工晶体类及运动医学类医用耗材集中带量采购', ARRAY['运动医学']);

ALTER TABLE orth_catalog.procurement_event DROP CONSTRAINT procurement_event_event_type_check;
ALTER TABLE orth_catalog.procurement_event ADD CHECK (event_type IN
    ('submission', 'provisional_award', 'official_award', 'annual_renewal', 'local_execution',
     'product_information_maintenance', 'product_information_confirmation', 'product_information_notice',
     'transition', 'catalog_update', 'historical_data_reporting', 'demand_reporting',
     'award_supplement'));

INSERT INTO orth_catalog.procurement_event
    (event_id, round_id, region, event_type, announced_on, effective_from, effective_to,
     summary, price_disclosure, publisher, notice_title, notice_url, notice_location, evidence)
VALUES
    ('sports-national-2023', 'GH-HD2023-1', NULL, 'official_award', '2023-12-13', NULL, NULL,
     '联采办公布正式中选结果和中选产品供应清单。运动医学专题收录两份附件的运动医学条目，分别保留申报类别价格及供应配置金额。地方执行日期见各地通知。', 'disclosed',
     '国家组织高值医用耗材联合采购办公室', '关于公布国家组织人工晶体类及运动医学类医用耗材集中带量采购中选结果的通知',
     'https://hc.tjmpc.cn:10128/public/show14424.html', '正文、附件1及附件2',
     '{"attachments":[{"title":"附件1 正式中选结果","url":"https://hc.tjmpc.cn:10128/upload/202312/13/202312131741021926.docxn","location":"表1，第63–452行，F列","sha256":"33e6059b52f1577c2c158f30cc456c1c99810e04f004ac623d2ee3f3fcb5aa12"},{"title":"附件2 中选产品供应清单","url":"https://hc.tjmpc.cn:10128/upload/202312/13/202312131741245146.docxn","location":"表1，第98–1163行，F列","sha256":"52cf7d6746fa883eff9501f4b49c47be8e6169f04617f3f56d312cb31d286ff9"}]}'),
    ('sports-qinghai-2024', 'GH-HD2023-1', '青海省', 'local_execution', '2024-04-30', '2024-05-15', '2026-05-15',
     '青海自2024年5月15日执行，采购周期两年。执行部件价取附件2的部件信息表。其规格型号信息表用于核对原表部件标识及注册证。', 'disclosed',
     '青海省医疗保障局', '青海省医疗保障局关于执行国家组织人工晶体类和运动医学类医用耗材集中带量采购中选结果的通知',
     'https://ybj.qinghai.gov.cn/2024-04/30/c_1130137361.htm', '青医保局函〔2024〕64号，第二、三节及附件1–3',
     '{"attachments":[{"title":"附件1 正式中选结果","url":"https://ybj.qinghai.gov.cn/1130137361_17144445100981n.docx","location":"表1，第63–452行，F列","sha256":"970fe24e87b6fc3441bb45a4bde87cff2fd32ec51564f2ae839b668ecdf63afb"},{"title":"附件2 中选产品供应清单","url":"https://ybj.qinghai.gov.cn/download/20240506/rgjtyyhccgqd.xlsx","location":"部件信息 O列为金额；规格型号信息 B、E、M、N、P列核对品规","sha256":"20e1f12dcddf9083bcf5d666772d1c20ac66d9f8832b9cdf72060fc4f41f94cd"},{"title":"附件3 首年协议量分配明细","url":"https://ybj.qinghai.gov.cn/1130137361_17144445457351n.xlsx","location":"运动医学类耗材协议量明细 J列为申报价格，N列为协议采购量","sha256":"c40834c67a6fae0694fbcceda8c2c72594ed4d97093515857b787159844ec9cd"}]}'),
    ('sports-shenzhen-2024', 'GH-HD2023-1', '广东省深圳市', 'local_execution', '2024-06-26', '2024-05-31', '2026-05-31',
     '深圳自2024年5月31日执行，采购周期两年。官网公开日期为6月26日。附件4部件信息表披露中选部件价，附件3另列机构协议采购量。', 'disclosed',
     '深圳市医疗保障局', '深圳市医疗保障局关于做好国家组织人工晶体类及运动医学类医用耗材集中带量采购和使用工作的通知',
     'https://hsa.sz.gov.cn/gkmlpt/content/11/11388/post_11388193.html?jump=true', '第二节、附件1、3及4',
     '{"attachments":[{"title":"附件1 正式中选结果","url":"https://hsa.sz.gov.cn/attachment/1/1458/1458228/11388193.docx","location":"表1，第63–452行，F列","sha256":"17de21f14fe04985c3b25689ce58d769a0c7833c5379cc745fd259d909d7893b"},{"title":"附件3 首年协议采购量","url":"https://hsa.sz.gov.cn/attachment/1/1458/1458230/11388193.xlsx","location":"运动医学类 G列为申报价格，K列为协议采购量","sha256":"9d300a6e8f07c939cd08ed62d9b24977a47f29e9f67401c9d0c16c327b0d2994"},{"title":"附件4 中选供应清单","url":"https://hsa.sz.gov.cn/attachment/1/1458/1458231/11388193.xlsx","location":"部件信息 N列为金额；规格型号信息 B、E、M、N、P列核对品规","sha256":"5267bcd8eddb9a3fbbd045f9a6d26fb788acfb9f0e367c4eae900d7988ae7aca"}]}'),
    ('sports-jiangsu-supplement-2025', 'GH-HD2023-1', '江苏省', 'award_supplement', '2025-01-20', '2025-01-24', NULL,
     '江苏按原项目采购文件和联采办下发清单执行。官网当前附件3包含9条半月板缝合系统型号及其原表金额。', 'disclosed',
     '江苏省医疗保障局', '关于新增国家组织集中带量采购中选产品有关事项的通知',
     'https://ybj.jiangsu.gov.cn/art/2025/1/20/art_73935_11478375.html', '正文及附件3',
     '{"attachments":[{"title":"附件3 运动医学增补产品清单","url":"https://ybj.jiangsu.gov.cn/module/download/downfile.jsp?classid=0&filename=0157cf8ac5d54f93b3cf6267c4a8d3b5.pdf","location":"第1–2页，第1–9行，末列","sha256":"8c78c9d7949aa23fe8995f846f7c75076d6e07ef5b03c4163768d7e16971ed75"}]}'),
    ('sports-beijing-demand-2025', 'GH-HD2023-1', '北京市', 'demand_reporting', '2025-06-27', '2025-06-30', '2025-07-11',
     '北京市组织填报第二年度协议需求量，机构填报至7月7日，区级审核至7月10日。', 'not_disclosed',
     '北京市医药集中采购服务中心', '关于开展国家组织人工晶体类及运动医学类医用耗材集中带量采购第二年度协议续签采购需求量填报工作的通知',
     'https://ybj.beijing.gov.cn/zczxs/2020_hcgga/202506/t20250627_4129921.html', '第二至五节', '{}'),
    ('sports-beijing-renewal-2025', 'GH-HD2023-1', '北京市', 'annual_renewal', '2025-09-29', '2025-09-30', NULL,
     '合并考核两年协议采购量，9月30日更新协议量及序时进度，并开展三方协议续签。公告重申原采购周期截至2026年6月28日。', 'not_disclosed',
     '北京市医药集中采购服务中心', '关于执行国家组织人工晶体类及运动医学类医用耗材集中带量采购第二年度协议续签中选结果有关工作的通知',
     'https://ybj.beijing.gov.cn/zczxs/2020_hcgga/202509/t20250929_4214143.html', '第一至三节', '{}'),
    ('sports-jilin-20260804', 'GH-HD2023-1', '吉林省', 'catalog_update', '2026-09-03', '2026-09-03', NULL,
     '执行供应清单20260804版。清单由吉林招采管理系统提供，公开通知只证实版本与执行日。', 'not_disclosed',
     '吉林省公共资源交易中心', '关于执行国家组织人工晶体及运动医学类医用耗材集中带量采购相关产品清单（20260804版）的通知',
     'https://www.ggzyzx.jl.gov.cn/jyxx/yxcg/hc/202609/t20260903_3667871.html', '正文第一段', '{}'),
    ('sports-jilin-20260915', 'GH-HD2023-1', '吉林省', 'catalog_update', '2026-10-13', '2026-10-13', NULL,
     '执行供应清单20260915版。清单由吉林招采管理系统提供，公开通知只证实版本与执行日。', 'not_disclosed',
     '吉林省公共资源交易中心', '关于执行国家组织人工晶体及运动医学类医用耗材集中带量采购相关产品清单（20260915版）的通知',
     'https://www.ggzyzx.jl.gov.cn/jyxx/yxcg/hc/202610/t20261013_3678434.html', '正文第一段', '{}');
