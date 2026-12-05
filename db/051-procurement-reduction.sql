-- Reviewed, independently located price facts for a declared comparison round.
-- The facts carry their own scope and dates so publication of an attachment alone cannot create a pair.
CREATE TABLE orth_catalog.procurement_reduction_price (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    category text NOT NULL CHECK (btrim(category) <> ''),
    comparison_round_id text NOT NULL REFERENCES orth_catalog.procurement_round(round_id),
    comparison_region text NOT NULL CHECK (btrim(comparison_region) <> ''),
    side text NOT NULL CHECK (side IN ('baseline', 'award')),
    round_id text NOT NULL REFERENCES orth_catalog.procurement_round(round_id),
    region text NOT NULL CHECK (btrim(region) <> ''),
    subject_kind text NOT NULL CHECK (subject_kind IN ('kit', 'kit_category', 'component', 'product_spec')),
    subject_key text NOT NULL CHECK (btrim(subject_key) <> ''),
    subject text NOT NULL CHECK (btrim(subject) <> ''),
    match_basis text NOT NULL CHECK (btrim(match_basis) <> ''),
    pricing_basis text NOT NULL CHECK (btrim(pricing_basis) <> ''),
    amount numeric(20, 6) CHECK (amount <> 'NaN'::numeric),
    currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    unit text NOT NULL CHECK (btrim(unit) <> ''),
    service_fee text NOT NULL CHECK (service_fee IN ('included', 'excluded', 'not_applicable', 'unknown')),
    price_type text NOT NULL CHECK (price_type IN ('official_award', 'official_transaction', 'listing', 'linkage', 'provisional', 'reference')),
    announced_on date NOT NULL,
    publication jsonb NOT NULL CHECK (coalesce(
        publication->>'url' ~ '^https://[^/@ ]+([/?#]|$)'
        AND btrim(publication->>'publisher') <> ''
        AND btrim(publication->>'title') <> ''
        AND btrim(publication->>'location') <> '', false)),
    source jsonb NOT NULL CHECK (coalesce(
        source->>'url' ~ '^https://[^/@ ]+([/?#]|$)'
        AND btrim(source->>'title') <> ''
        AND btrim(source->>'location') <> ''
        AND source->>'sha256' ~ '^[0-9a-f]{64}$', false)),
    pricing_rule jsonb NOT NULL CHECK (coalesce(
        pricing_rule->>'url' ~ '^https://[^/@ ]+([/?#]|$)'
        AND btrim(pricing_rule->>'title') <> ''
        AND btrim(pricing_rule->>'location') <> '', false)),
    decision jsonb,
    execution_source jsonb
);

CREATE INDEX procurement_reduction_scope_date
    ON orth_catalog.procurement_reduction_price (category, comparison_round_id, comparison_region, announced_on);

CREATE VIEW orth_catalog.procurement_reduction_price_v1 AS
SELECT price.*
FROM orth_catalog.procurement_reduction_price price
JOIN orth_catalog.procurement_round original
  ON original.round_id = price.round_id AND price.category = ANY(original.categories)
JOIN orth_catalog.procurement_round comparison
  ON comparison.round_id = price.comparison_round_id AND price.category = ANY(comparison.categories);

REVOKE ALL ON orth_catalog.procurement_reduction_price, orth_catalog.procurement_reduction_price_v1 FROM PUBLIC;
GRANT SELECT ON orth_catalog.procurement_reduction_price_v1 TO orth_application;

-- Hubei published both national supply editions with individual product-system amounts.
-- The reviewed set covers identical, complete four-component knee systems with a reconciled full quote on both sides.
WITH verified (code, subject, first_row, renewal_row, first_amount, renewal_amount, first_award_no, renewal_award_no) AS (
    VALUES
        ('GH0201000286', '初次全膝关节置换术系统1 · 天津康尔诺科技有限公司', 25985, 2629, 3988, 5432, 93, 156),
        ('GH0201000292', 'Vanguard PS高屈曲度后稳定型全膝关节 · 捷迈（上海）医疗国际贸易有限公司', 26009, 1288, 5799, 5423, 88, 123),
        ('GH0201000338', '强生膝01-Attune-PS-固定 · 强生（上海）医疗器材有限公司', 26205, 1804, 7199, 5434, 90, 127),
        ('GH0201000450', '人工膝关节 · 北京优材京航生物科技有限公司', 26768, 869, 4200, 5430, 109, 141),
        ('GH0201000546', '多半径全膝关节 · 大博医疗科技股份有限公司', 27152, 1052, 6092, 5266, 115, 116),
        ('GH0201000547', '渐变半径全膝关节 · 大博医疗科技股份有限公司', 27156, 1056, 6092, 5266, 115, 116),
        ('GH0201000549', '初次全膝关节置换术系统1 · 深圳市博恩医疗器材有限公司', 27164, 2138, 2977, 5434, 99, 163),
        ('GH0201000550', '初次全膝关节置换术系统2 · 深圳市博恩医疗器材有限公司', 27168, 2142, 2977, 5434, 99, 163),
        ('GH0201000551', '全膝关节置换系统 · 北京华康天怡生物科技有限公司', 27172, 525, 3645, 5433, 105, 143),
        ('GH0201000552', '初次全膝关节置换术系统1 · 武汉医佳宝生物材料有限公司', 27176, 2787, 4600, 5434, 95, 167),
        ('GH0201000563', '天衍膝-1 · 天衍医疗器材有限公司', 27226, 2766, 4000, 5434, 92, 161)
), editions (side, round_id, announced_on, publication, workbook, pricing_rule, decision, execution_source) AS (
    VALUES
        ('baseline', 'GH-HD2021-1', DATE '2022-08-23',
         '{"publisher":"湖北省公共资源交易中心（省政府采购中心）药械采购处","title":"关于重新申报人工关节非中选产品信息的通知","url":"https://www.hbyxjzcg.cn/drug/show18270.html","location":"开头及附件 1：国家联采办下发的人工关节更新目录"}'::jsonb,
         '{"url":"https://www.hbyxjzcg.cn/upload/202208/23/%E9%99%84%E4%BB%B61.%E4%BA%BA%E5%B7%A5%E5%85%B3%E8%8A%82%E6%9C%80%E6%96%B0%E4%BB%B7%E6%A0%BC%E8%81%94%E9%87%87%E5%B9%B3%E5%8F%B0%E7%9C%81%E7%BA%A7%E4%B8%8B%E8%BD%BD0623.xlsx","title":"人工关节最新价格联采平台省级下载 0623","sha256":"1247360a56114e9d9504f3a4e764a0e4d51bad796586dccbfe8f72df39027de7"}'::jsonb,
         '{"title":"国家组织人工关节集中带量采购文件","url":"https://ylbz.gansu.gov.cn/ylbzj/c107125/202108/1786307/files/78560a63120549d7a5b6264120204c36.pdf#page=33","location":"第二部分第二节（四）第 3 项，正文第 29–31 页"}'::jsonb,
         '{"title":"关于公布国家组织人工关节集中带量采购中选结果的通知","url":"https://hc.tjmpc.cn:10128/public/show14378.html","sha256":"095ce1bf6d92e51e332465dd5c46541831906c1048b73a2d89925fcefda00169"}'::jsonb,
         '{"title":"湖北省关于做好国家组织人工关节集中带量采购中选结果执行工作的通知","url":"https://www.hbyxjzcg.cn/drug/show17145.html","location":"第一节，参与机构及中选产品范围"}'::jsonb),
        ('award', 'GH-HD2024-1', DATE '2024-12-24',
         '{"publisher":"湖北省公共资源交易中心（省政府采购中心）药械采购处","title":"关于开展部分集采中选产品信息比对工作的通知","url":"https://hbyxjzcg.cn/work/show25003.html","location":"附件：人工关节接续供应清单 20241115 版"}'::jsonb,
         '{"url":"https://hbyxjzcg.cn/upload/202412/24/202412241015272073.xlsx","title":"人工关节集中带量采购协议期满接续采购供应清单（20241115 版）","sha256":"b07e64d985de3b0e4436c3cad9cccaf56ba6adf71a45ffb5a4ab76c98baa3d5a"}'::jsonb,
         '{"title":"人工关节集中带量采购协议期满接续采购文件","url":"https://www.nhsa.gov.cn/module/download/downfile.jsp?classid=0&filename=b7cee42cfccc4c8a8a947ee4891606a0.pdf#page=26","location":"第二部分第二节（四）第 3 项，正文第 24–25 页"}'::jsonb,
         '{"title":"关于公布人工关节集中带量采购协议期满接续采购中选结果的通知","url":"https://hc.tjmpc.cn:10128/public/show14438.html","sha256":"ba4362f16fa4c361feea0ac63fe55678e5d85cdfa75a5172396f612d0a3affae"}'::jsonb,
         '{"title":"鄂药采联办〔2024〕19号","url":"https://www.hbyxjzcg.cn/upload/202410/12/202410121724149435.pdf#page=3","location":"第一节第（二）、（三）项及第二节，接续目录、执行价格及适用范围","sha256":"6abb26f7a1f29f7d9b99608c60594773f3f309ff8a6c24acc65936b5813f63d3"}'::jsonb)
)
INSERT INTO orth_catalog.procurement_reduction_price
    (category, comparison_round_id, comparison_region, side, round_id, region, subject_kind, subject_key, subject,
     match_basis, pricing_basis, amount, currency, unit, service_fee, price_type, announced_on,
     publication, source, pricing_rule, decision, execution_source)
SELECT '人工关节', 'GH-HD2024-1', '湖北省', e.side, e.round_id, '湖北省', 'kit', v.code, v.subject,
       '两版系统编码、系统编号、申报企业及四个部件的编号和注册证号一致。套价包含髌骨假体和伴随服务。',
       '初次全膝关节整套中选申报价', CASE WHEN e.side = 'baseline' THEN v.first_amount ELSE v.renewal_amount END,
       'CNY', '元/套', 'included', 'official_award', e.announced_on, e.publication,
       e.workbook || jsonb_build_object('location', CASE WHEN e.side = 'baseline' THEN
           format('关节系统采购目录表 J%s:J%s，部件价 AC%s:AC%s，单列伴随服务费 L%s', v.first_row, v.first_row + 3,
                  v.first_row, v.first_row + 3, v.first_row)
         ELSE
           format('系统表 J%s:J%s，部件价 AA%s:AA%s', v.renewal_row, v.renewal_row + 3,
                  v.renewal_row, v.renewal_row + 3)
         END),
       e.pricing_rule, e.decision || jsonb_build_object('location',
           CASE WHEN e.side = 'baseline' THEN format('内嵌表序号 %s，中选资格', v.first_award_no)
           ELSE format('内嵌表序号 %s，G 列类别中选价', v.renewal_award_no) END),
       e.execution_source
FROM verified v CROSS JOIN editions e;

INSERT INTO orth_catalog.procurement_event
    (event_id, round_id, region, event_type, announced_on, effective_from, effective_to, summary,
     price_disclosure, publisher, notice_title, notice_url, notice_location, evidence)
VALUES
    ('gh-hd2024-1-hubei-execution', 'GH-HD2024-1', '湖北省', 'local_execution', DATE '2024-10-12',
     DATE '2024-10-31', DATE '2027-10-31',
     '湖北按国家人工关节接续采购目录的正式中选价执行，采购周期三年。范围包括全省公立医疗机构、驻鄂军队医疗机构及自愿参加的医保定点社会办医疗机构。',
     'referenced', '湖北省药械集中采购部门联席会议办公室', '鄂药采联办〔2024〕19号',
     'https://www.hbyxjzcg.cn/upload/202410/12/202410121724149435.pdf#page=3',
     '第一节第（二）、（三）项及第二节',
     '{"referenced_award_event_id":"gh-hd2024-1-award",
       "execution_date_location":"正文第 4 页，第二节第（二）项",
       "price_rule_location":"正文第 3 页，第一节第（三）项"}');
