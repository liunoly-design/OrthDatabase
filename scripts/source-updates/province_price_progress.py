"""Coded price coverage and comparable provincial catalogue totals."""

from contextlib import closing
from functools import lru_cache
import json
import re
import sqlite3
from pathlib import Path
from tempfile import NamedTemporaryFile

from progress_matrix import iso_day, make_action, origin_allowed, read_json


SHORT_NAMES = {
    'C01': '非血管介入', 'C02': '血管介入', 'C03': '骨科', 'C04': '神经外科',
    'C05': '心脏外科', 'C06': '人工器官', 'C07': '口腔', 'C08': '眼科',
    'C09': '体外循环', 'C10': '血液净化', 'C11': '吻缝合器', 'C12': '修补材料',
    'C13': '中医材料', 'C14': '基础卫生', 'C15': '止血防粘连', 'C16': '注射穿刺',
    'C17': '功能敷料', 'C99': '限制使用', 'IVD': '体外诊断试剂',
}

BONE = {
    'C03-joint': '人工关节', 'C03-spine': '脊柱', 'C03-trauma': '创伤', 'C03-sports': '运动医学',
}

WORKBOOK_FOLDERS = {
    '北京': '北京/official-portal', '天津': '天津/official-portal',
    '山西': '山西/official-portal', '内蒙古': '内蒙古/official-portal', '辽宁': '辽宁/official-portal',
    '安徽': '安徽/official-portal', '山东': '山东/official-portal',
    '河南': '河南/official-trading', '广东': '广东/official-trading', '重庆': 'chongqing-medical-bureau',
}

OTHER_DATABASES = {
    '吉林': ('吉林/official-column/workbooks-2026-10-11.sqlite3', 'named_workbook', '吉林/README.md', '2026 年 10–11 月公开工作簿'),
    '黑龙江': ('黑龙江/procurement/workbooks-2026.sqlite3', 'named_workbook', '黑龙江/procurement/README.md', '2026 年公开耗材工作簿'),
    '湖南': ('hunan-2026-public/hunan-2026-price-and-code.sqlite3', 'hunan', 'hunan-2026-public/README.md', '2026 年省公开耗材价格'),
    '湖北': ('湖北/official-dynamic-2026/hubei-official-2026.sqlite3', 'hubei', '湖北/official-dynamic-2026/README.md', '2026 年省公开挂网与调价原表'),
    '海南': ('海南/official-procurement/hainan-public-prices-2024-2026.sqlite3', 'workbook', '海南/official-procurement/README.md', '2024–2026 年公开招采工作簿'),
    '贵州': ('贵州/official-portal-evidence/guizhou-public-prices-2022-2026.sqlite3', 'workbook', '贵州/official-portal-evidence/README.md', '2022–2026 年公开招采工作簿'),
    '江西': ('江西/historical-and-2026/jiangxi-payment-2023-2026.sqlite3', 'jiangxi', '江西/historical-and-2026/README.md', '历版省医保支付目录'),
    '江苏': ('江苏/苏州医用材料库/suzhou-materials.sqlite3', 'suzhou', '江苏/苏州医用材料库/README.md', '苏州市医保支付标准'),
}

LOCAL = 'provincial'
CATALOGUE_CODES = re.compile(r'C(?:[0-9]{14}|[0-9]{19}|[0-9]{26})', re.ASCII)
ROUND_CATEGORIES = {
    '人工关节': 'C03-joint', '骨科脊柱': 'C03-spine', '运动医学': 'C03-sports',
    '骨科创伤': 'C03-trauma', '人工晶体': 'C08',
}
# Price fields and editions are selected from the archived source schemas. These
# joins use original component keys within one edition, never a name-only match.
ROUND_LOOKUPS = {
    'spine-first': ('national/spine-supply-2023-versions/spine-supply-comparison.sqlite3', 'spine',
                    '2023 年 4 月内蒙古公开的同轮供应附件'),
    'joint-renewal': ('national/joint-supply-2024-2025/joint-supply-2024-2025.sqlite3', 'joint',
                      '20250520 版同轮供应附件'),
    'sports-first': ('national/sports-supply-2025/sports-supply-2025.sqlite3', 'sports',
                     '20250730 版同轮供应附件'),
    'lens-first': ('national/sports-supply-2025/sports-supply-2025.sqlite3', 'lens',
                   '20250730 版同轮供应附件'),
}
REPLACED_REPORTS = {
    *(f'province-price-shanxi-{code}' for code in ('c01','c02','c03','c11','c14','c16','ivd')),
    *(f'province-price-neimenggu-{code}' for code in ('c01','c02','c03','c04','c07','c10','c14','c15','c16','ivd')),
}


def open_readonly(path):
    return closing(sqlite3.connect(path.resolve().as_uri() + '?mode=ro', uri=True))


@lru_cache(maxsize=8)
def classes(path, size, modified):
    with open_readonly(path) as db:
        return db.execute('SELECT DISTINCT substr(code,1,3), level_1 FROM consumables ORDER BY 1').fetchall()


def workbook_rows(amounts, observations, key, price, extra='NULL'):
    locator = 'json_array(' + ', '.join(f'c.{field}' for field in key) + ')'
    joins = ' AND '.join(f'p.{field}=c.{field}' for field in key)
    return f"""SELECT c.code, {locator} AS locator, p.{price} AS amount, {extra} AS source_url
               FROM {observations} c JOIN {amounts} p ON {joins}"""


QUERIES = {
    'workbook': """SELECT c.code, printf('%s · %s 第%d行 [%s]', f.file, s.name, c.excel_row,
                                      coalesce(json_extract(s.columns, '$[' || (p.excel_column - 1) || ']'), '原表金额')) AS locator,
                          p.decimal_yuan AS amount, f.source_notice AS source_url
                   FROM code_observation c JOIN price p USING(sheet_id,excel_row)
                   JOIN sheet s ON s.id=c.sheet_id JOIN source f ON f.id=s.source_id""",
    'named_workbook': workbook_rows('amount', 'code_observation', ('file','sheet','physical_row'), 'value_text'),
    'hunan': workbook_rows('price_cell', 'specification', ('sheet_id','excel_row'), 'decimal_yuan_text'),
    'hubei': """SELECT nhsa_code AS code, printf('%s · %s 第%d行 [%s]', label,sheet,row_number,j.key) AS locator,
                      j.value AS amount, NULL AS source_url FROM source_row, json_each(price_json) j""",
    'jiangxi': """SELECT code, printf('%s 第%d行',version,source_row) AS locator,
                         payment_yuan_text AS amount, NULL AS source_url FROM payment""",
    'suzhou': """SELECT national_class_code AS code, source_id AS locator,
                        NULL AS amount, NULL AS source_url FROM material WHERE positive_payment_standard=1""",
    'yunnan': """SELECT code, printf('目录第%d页 · 第%d条 · %s',page_number,ordinal,product) AS locator,
                        price_yuan AS amount, NULL AS source_url FROM listing""",
    'xinjiang': """SELECT code_27 AS code, '目录序号 ' || serial AS locator, listing_price AS amount,
                          NULL AS source_url FROM listed_product""",
    'ningxia': """SELECT code, '调价记录 ' || adjustment_id AS locator, price_after_yuan AS amount,
                         NULL AS source_url FROM adjustment""",
    'tianjin-payment': """SELECT classification_code AS code, source_cell AS locator, amount_cny AS amount,
                                 official_attachment_url AS source_url FROM verified_payment_limits""",
    'shanxi-payment': """SELECT code_15 AS code, printf('%s 第%d行',official_sheet,official_excel_row) AS locator,
                                payment_cap_yuan_text AS amount, NULL AS source_url FROM numeric_payment""",
    'nx-formal': """SELECT code_20 AS code, printf('正式表第%d行 · 产品编号 %s',physical_row,product_id) AS locator,
                          listing_price_yuan AS amount, NULL AS source_url FROM listing WHERE stage='formal'""",
    'nx-balloon': """SELECT code_27 AS code, printf('%s 第%d行',sheet,source_row) AS locator,
                            price_yuan AS amount, NULL AS source_url FROM product WHERE notice_id='24036'""",
    'beijing-awards': """SELECT a.code, printf('2024-04-07 附件第%d页 · 表格第%d行',
                               a.source_page,a.page_grid_row) AS locator,
                               a.price_yuan AS amount, s.url AS source_url
                        FROM award a JOIN source s USING(version) WHERE a.version='2024-04-07'""",
    'sh-trauma': """WITH batches(proposed_date,formal_date) AS (VALUES
                        ('2024-08-14','2025-02-10'), ('2025-11-13','2025-12-11'),
                        ('2026-02-04','2026-03-25'), ('2026-04-23','2026-06-03'),
                        ('2026-08-07','2026-09-04')
                    ),
                    prices AS (
                        SELECT r.*, s.url, s.date, coalesce(
                            json_extract(r.amounts_json,'$."中选价（元）"'),
                            json_extract(r.amounts_json,'$."中选价(元)"')) AS formal_amount
                        FROM price_row r JOIN source s USING(sha256)
                    )
                    SELECT c.value AS code, printf('正式 %s 第%d页第%d行 · 采购单元 %s · 编码出处 %s 第%d页第%d行',
                           f.date,f.page,f.source_row,f.identifier,p.date,p.page,p.source_row) AS locator,
                           f.formal_amount AS amount, f.url AS source_url
                    FROM batches b JOIN prices f ON f.date=b.formal_date
                    JOIN prices p ON p.date=b.proposed_date AND p.identifier=f.identifier
                    JOIN json_each(p.codes_json) c
                    WHERE f.identifier<>'' AND p.codes_json<>'[]'
                      AND round(CAST(f.formal_amount AS REAL)*100)=round(100*(
                        CAST(json_extract(p.amounts_json,'$."产品拟中选价格（元）"') AS REAL) +
                        coalesce(CAST(json_extract(p.amounts_json,'$."伴随服务价格（元）"') AS REAL),0)))""",
    'gd-formal-2024': """SELECT code, printf('%s · %s 第%d行 [%s]',source_file,sheet_name,excel_row,label) AS locator,
                                decimal_yuan AS amount, notice_url AS source_url
                         FROM recovered_price_code WHERE notice_url=
                             'https://www.gdmede.com.cn/announcement/consumables/detail?id=1785250701438357504'
                           AND label='最小计量单位挂网价'""",
    'gd-sports-adjustment': """SELECT nhsa_code AS code, printf('广东第%d行 · 国采规格第%d行 · 中选部件第%d行 · 单位 %s',
                                      guangdong_excel_row,national_specification_excel_row,national_product_excel_row,
                                      guangdong_pricing_unit) AS locator, guangdong_adjusted_price_yuan AS amount,
                                      NULL AS source_url FROM matched_price""",
    'corps': """SELECT code_27 AS code, printf('%s · %s 第%d行 [%s]',a.file,a.sheet,a.physical_row,a.label) AS locator,
                      a.numeric_text AS amount, s.notice_url AS source_url
                FROM product p JOIN amount a USING(file,sheet,physical_row) JOIN source s USING(file,sheet)""",
    'spine': """SELECT current_code AS code, printf('规格表第%d行 · 部件价格表第%d行',specification_excel_row,catalogue_excel_row) AS locator,
                       component_price AS amount, NULL AS source_url FROM specification_price
                WHERE edition='nmg-2023-04' AND state='招标范围内-投标-中标'""",
    'joint': """WITH winners AS MATERIALIZED (
                    SELECT component_id,registration,row_number,component_price_yuan FROM item
                    WHERE edition='20250520' AND role='system' AND system_status LIKE '是%'
                      AND component_status IN ('招标范围内-投标-中标','招标范围内-视为中选部件')
                      AND CAST(component_price_yuan AS REAL)>0 AND component_id<>'' AND registration<>''
                )
                SELECT s.nhsa_code AS code, printf('规格表第%d行 · 部件价格表第%d行',s.row_number,p.row_number) AS locator,
                       p.component_price_yuan AS amount, NULL AS source_url
                FROM winners p CROSS JOIN item s INDEXED BY join_by_component USING(component_id,registration)
                WHERE s.edition='20250520' AND s.role='specification'""",
}
for key, prefix in [('sports', 'C03'), ('lens', 'C08')]:
    QUERIES[key] = f"""WITH winners AS MATERIALIZED (
                         SELECT status_scope,component,excel_row,amount_yuan FROM detail
                         WHERE source_id='20250730-all' AND role='product' AND status_scope='selected'
                           AND status_original IN ('集采范围内-中选','集采范围内-视为中选')
                           AND CAST(amount_yuan AS REAL)>0 AND component<>''
                      )
                      SELECT s.nhsa_code_original AS code, printf('规格表第%d行 · 中选部件表第%d行',
                             s.excel_row, p.excel_row) AS locator, p.amount_yuan AS amount, NULL AS source_url
                      FROM winners p CROSS JOIN detail s INDEXED BY component USING(status_scope,component)
                      WHERE s.source_id='20250730-all' AND s.role='specification'
                        AND s.nhsa_code_original LIKE '{prefix}%'"""

# General-purpose archive indices preserve all numeric fields from mixed files.
# Treat these as coded leads until a formal catalogue/price column is checked.
MIXED = {'workbook', 'named_workbook', 'hunan', 'hubei', 'corps'}
CODE_FILTER = """length(code) IN (15,20,27) AND code LIKE 'C%'
                 AND substr(code,2) NOT GLOB '*[^0-9]*'"""


def positive(kind):
    return '1' if kind == 'suzhou' else 'CAST(amount AS REAL)>0'


def counts_from_sql(path, kind, sql):
    query = f"""WITH priced AS ({sql})
                SELECT substr(code,1,3), count(DISTINCT CASE WHEN length(code)=27 THEN code END),
                       count(DISTINCT CASE WHEN length(code)<27 THEN code END)
                FROM priced WHERE {CODE_FILTER} AND {positive(kind)}
                GROUP BY 1 ORDER BY 1"""
    with open_readonly(path) as db:
        return {key: dict(codes=codes, class_codes=classes) for key,codes,classes in db.execute(query)}


def formal_records(path, kind):
    payload = read_json(path)
    if kind == 'shanxi-formal':
        rows = payload['formal_public_batches']['rows']
        return [(row['code'], row['price_yuan'],
                 f"{row['file']} · {row['sheet']} 第{row['excel_row']}行 · 山西挂网申报价", row['notice']) for row in rows]
    catalogue = payload['formal_2024_price_adjustment']
    return [(row['code'], row['price_yuan'], f"原表第{row['excel_row']}行 · 调整后挂网价格", catalogue['source']['notice'])
            for row in catalogue['original_positive_rows'] if row['code']]


def code_records(root, definition, code):
    path = root / definition['file']
    kind = definition['kind']
    if kind in QUERIES:
        # Explicit query parameters and registered local paths keep lookup read-only.
        query = f"""SELECT DISTINCT code,amount,locator,source_url FROM ({QUERIES[kind]})
                    WHERE code=? AND {positive(kind)} ORDER BY locator,amount LIMIT 21"""
        with open_readonly(path) as db:
            result = db.execute(query, (code,)).fetchall()
    else:
        result = [row for row in formal_records(path, kind) if row[0] == code]
    return [dict(code=code, amount=amount, locator=locator, url=url if url and url.startswith(('http://','https://')) else None)
            for code,amount,locator,url in result[:21]]


def listed_codes(root, definition, prefix, after):
    path = root / definition['file']
    kind = definition['kind']
    if kind not in QUERIES:
        return sorted({code for code, *_ in formal_records(path, kind)
                       if code.startswith(prefix) and code > after and CATALOGUE_CODES.fullmatch(code)})[:21]
    query = f"""SELECT DISTINCT code FROM ({QUERIES[kind]})
                WHERE code >= ? AND code < ? AND code > ?
                AND {CODE_FILTER} AND {positive(kind)} ORDER BY code LIMIT 21"""
    with open_readonly(path) as db:
        return [code for (code,) in db.execute(query, (prefix, prefix + ':', after))]


def lookup_counts(root, location, kind, cached):
    path = root / location
    meta = path.stat()
    wal = path.with_name(path.name + '-wal')
    revision = [meta.st_size, meta.st_mtime_ns, wal.stat().st_mtime_ns if wal.is_file() else 0,
                kind, QUERIES.get(kind), CODE_FILTER]
    key = f'{kind}:{location}'
    if cached.get(key, {}).get('revision') == revision:
        return cached[key]['counts']
    if kind in QUERIES:
        counts = counts_from_sql(path, kind, QUERIES[kind])
    else:
        by_category = {}
        for code, *_ in formal_records(path, kind):
            if CATALOGUE_CODES.fullmatch(code):
                by_category.setdefault(code[:3], set()).add(code)
        counts = {key: dict(codes=len(codes), class_codes=0) for key,codes in by_category.items()}
    cached[key] = dict(revision=revision, counts=counts)
    return counts


def price_catalogues(root, rows):
    listings = {area: (f'{folder}/official-prices.sqlite3', 'workbook', f'{folder}/README.md', '官方招采公告附件汇编')
                for area, folder in WORKBOOK_FOLDERS.items()}
    listings.update(OTHER_DATABASES)
    for area, record_id, db_name, kind in [
        ('云南','yunnan-directory',None,'yunnan'),
        ('新疆','xinjiang-current','public-listing.sqlite3','xinjiang'),
        ('宁夏','ningxia-adjustment','adjustments.sqlite3','ningxia'),
    ]:
        row = rows[record_id]
        audit = Path(row['evidence'])
        file = audit.with_name(db_name) if db_name else Path(str(audit).replace('-audit.json','.sqlite3'))
        listings[area] = (str(file.relative_to('provinces')), kind, str(audit.relative_to('provinces')), row['title'])
    action_ids = {'yunnan':'yunnan-directory','xinjiang':'xinjiang-current','ningxia':'ningxia-adjustment','hubei':'hubei-batch-11'}
    for area, (file, kind, proof, title) in listings.items():
        action_id = action_ids.get(kind, 'price:' + area)
        source = rows.get(action_id, {})
        yield area, dict(id=kind, file='provinces/' + file, kind=kind, title=title, evidence='provinces/' + proof,
                         action=action_id, url=source.get('url'), version=source.get('version'),
                         note=source.get('note'), official=source.get('official'), collected=source.get('collected'),
                         unit=source.get('unit'), status=source.get('status'), verified=kind not in MIXED,
                         price_field={'jiangxi':'医保支付标准','suzhou':'苏州市医保支付标准',
                                      'yunnan':'公开挂网价','xinjiang':'阳光挂网价','ningxia':'调价后挂网价'}.get(kind, '原表多种金额'))
    yield '新疆生产建设兵团', dict(id='corps', file='provinces/xinjiang-corps-public/corps-public-prices.sqlite3', kind='corps',
                               title='兵团公开招采工作簿汇编', evidence='provinces/xinjiang-corps-public/README.md',
                               action='price:新疆生产建设兵团', verified=False, price_field='原表多种金额')
    yield '天津', dict(id='payment-2025', file='provinces/天津/2025-basic-insurance-consumable-payment-catalogue/payment-catalogue.sqlite3',
                     kind='tianjin-payment', title='天津市基本医疗保险医用耗材目录（2025 年）',
                     evidence='provinces/天津/2025-basic-insurance-consumable-payment-catalogue/README.md',
                     url='https://ylbz.tj.gov.cn/xxgk/zcfg/ybjwj/202509/t20250905_7127019.html',
                     action='price:天津', verified=True, price_field='医保最高支付标准', effective_on='2025-09-18')
    yield '山西', dict(id='payment-2026', file='provinces/山西/shanxi-first-payment.sqlite3',
                     kind='shanxi-payment', title='山西省基本医疗保险医用耗材支付目录（第一批）',
                     evidence='provinces/山西/first-payment-audit.json',
                     url='https://ybj.shanxi.gov.cn/xxfb/xxgkml/202512/P020251231533748089190.xlsx',
                     action='price:山西', verified=True, price_field='医保最高支付限价', effective_on='2026-01-01')
    yield '宁夏', dict(id='formal-2026-11', kind='nx-formal',
                     file='provinces/宁夏/official-column/monthly-final-2026-11/november-listing.sqlite3',
                     title='2026 年 11 月正式挂网目录',
                     evidence='provinces/宁夏/official-column/monthly-final-2026-11/official-monthly-coverage.json',
                     url='https://nxyp.ylbz.nx.gov.cn/cms/detail.html?CatalogId=2&infoId=24485',
                     action='price:宁夏', verified=True, price_field='正式挂网价')
    yield '宁夏', dict(id='coronary-balloon', kind='nx-balloon',
                     file='provinces/宁夏/official-column/alliance-consumables-2023-2025/procurement.sqlite3',
                     title='冠脉介入球囊省际联盟执行价表', scope='alliance',
                     evidence='provinces/宁夏/official-column/alliance-consumables-2023-2025/README.md',
                     url='https://nxyp.ylbz.nx.gov.cn/cms/detail.html?CatalogId=2&infoId=24036',
                     action='price:宁夏', verified=True, price_field='中选价格', effective_on='2025-02-14')
    yield '北京', dict(id='beijing-awards', kind='beijing-awards',
                     file='provinces/北京/national-awarded-consumable-prices-2023-2024/beijing-award-prices.sqlite3',
                     title='北京公开的国家集采耗材中选价', scope='national', version='2024-04-07',
                     evidence='provinces/北京/national-awarded-consumable-prices-2023-2024/README.md',
                     url='https://ybj.beijing.gov.cn/zczxs/2020_zhgga/202112/t20211231_2580990.html',
                     action='price:北京', verified=True, price_field='中选价格',
                     note='公开历史快照。原附件提供 20 位分类码，未逐项分列执行日。')
    yield '上海', dict(id='sh-trauma', kind='sh-trauma',
                     file='provinces/上海/orthopedic-prices.sqlite3',
                     title='上海骨科创伤正式中选与季度增补', version='SH-HD2024-1',
                     evidence='provinces/上海/README.md',
                     url='https://www.smpaa.cn/xxgk/gggs/2025/02/10/16027.shtml',
                     collected=1613, unit='个带价采购单元', published_on='2025-02-10',
                     action='price:上海', verified=True, price_field='正式中选价',
                     note='同批次采购单元编号和总价均一致时，关联拟中选原表的 C 码。')
    yield '广东', dict(id='gd-formal-2024', kind='gd-formal-2024',
                     file='provinces/广东/price-unit-column-recheck-2026-12-05/prices.sqlite3',
                     title='广东新增议价挂网目录', version='2024-04', collected=16614, unit='条正数挂网价',
                     evidence='provinces/广东/price-unit-column-recheck-2026-12-05/README.md',
                     url='https://www.gdmede.com.cn/announcement/consumables/detail?id=1785250701438357504',
                     action='price:广东', verified=True, price_field='最小计量单位挂网价')
    yield '广东', dict(id='gd-sports-adjustment', kind='gd-sports-adjustment', scope='national',
                     file='national/sports-supply-2025/guangdong-april-price-crosscheck/price-crosscheck.sqlite3',
                     title='运动医学国采中选品在广东的价格调整', version='20250424',
                     evidence='national/sports-supply-2025/guangdong-april-price-crosscheck/audit.json',
                     url='https://www.gdmede.com.cn/announcement/consumables/detail?id=1915592050120593408',
                     action='price:广东', effective_on='2025-04-30', verified=True, price_field='调价后中选价',
                     note='国采项目归运动医学，原表的 774 个品规均是 C14 修复用缝线。')
    for area, kind, title, field, url, version in [
        ('山西','shanxi-formal','正式新增挂网第 19–24 批','山西挂网申报价',None,'2026 年第 19–24 批'),
        ('内蒙古','nmg-formal','自治区正式价格澄清第 2 批','调整后挂网价格',
         'https://ylbzj.nmg.gov.cn/yycgw/ycw_tzgg/ycw_hc/202406/t20240619_2526430.html','2024 年第 2 批'),
    ]:
        yield area, dict(id=kind, file=f'provinces/{area}/province-price-coverage/local-counts.json',kind=kind,title=title,
                         evidence=f'provinces/{area}/province-price-coverage/README.md', url=url, version=version,
                         action='price:山西:collect' if kind=='shanxi-formal' else 'price:' + area,
                         verified=True, price_field=field,
                         note='同品类全省现行同版分母待取得。',
                         normalizer=f'provinces/{area}/province-price-coverage/verify.py',
                         published_on='2024-06-19' if kind=='nmg-formal' else None)


def province_price_matrix(root, rows, matrix):
    records = {item['id']: item for item in rows}
    classification = root / 'nhsa/consumables-2026-10.sqlite3'
    meta = classification.stat()
    columns = [dict(id=code, short=SHORT_NAMES.get(code, code), title=full.split('-',1)[-1].replace(' ', ''))
               for code,full in classes(classification, meta.st_size, meta.st_mtime_ns)]
    columns.append(dict(id='IVD', short=SHORT_NAMES['IVD'], title='体外诊断试剂'))
    catalogues, evidence, lookups = {}, {}, {}
    totals = {area: records[key] for area,key in {'云南':'yunnan-directory','西藏':'tibet-reference','新疆':'xinjiang-current'}.items()}
    sources = read_json(root / '更新程序/sources.json')
    actions = matrix['actions']
    actions['price:山西:collect'] = make_action('shanxi-procurement', ['native', 'collect'], sources)
    cache_path = root / '进度看板/.价格目录编码缓存.json'
    try:
        cached = read_json(cache_path)
    except (FileNotFoundError, ValueError):
        cached = {}
    previous = dict(cached)

    def retry_source(key, action_id, url):
        action = actions[action_id]
        registered = sources[action['source']]
        if url == action['url'] or not url:
            return action_id
        matches = [name for name,record in sources.items() if origin_allowed(record, url)]
        source_id = action['source'] if origin_allowed(registered, url) else next(iter(matches), None)
        if source_id is None:
            return action_id
        actions[key] = make_action(source_id, ['item'], sources, url)
        return key

    def add(area, key, source, categories):
        key = f'price-source:{area}:{key}'
        source = {k:v for k,v in source.items() if v is not None}
        source.setdefault('scope', LOCAL)
        source.setdefault('action', f'price:{area}')
        source.setdefault('verified', False)
        source['action'] = retry_source(key, source['action'], source.get('url'))
        source.setdefault('url', actions[source['action']]['url'])
        source['categories'] = categories
        if 'kind' in source:
            lookups[key] = {name: source.pop(name) for name in ('file','kind')}
            source['lookup'] = True
        catalogues.setdefault(area, {})[key] = source
        for code in categories:
            evidence.setdefault(area, {}).setdefault(code, []).append(key)

    for area, source in price_catalogues(root, records):
        if not (root / source['file']).is_file() or not (root / source['evidence']).is_file():
            continue
        counts = lookup_counts(root, source['file'], source['kind'], cached)
        categories = {key:value for key,value in counts.items() if key in SHORT_NAMES}
        if source['kind'] == 'nmg-formal' and categories.get('C03',{}).get('codes') == 2:
            categories['C03-trauma'] = categories['C03']
        if source['kind'] == 'sh-trauma':
            categories['C03-trauma'] = categories.get('C03', {})
        if source['kind'] == 'gd-sports-adjustment':
            categories['C03-sports'] = {}
        add(area, source.pop('id'), source, categories)

    for item in rows:
        if item['group'] != 'province':
            continue
        area, key = item['area'], item.get('price_category')
        if f'price:{area}' not in actions:
            continue
        if item.get('province_price_total'):
            totals[area] = item
        if item['id'] in REPLACED_REPORTS:
            continue
        verified = bool(item.get('collected')) and (key in SHORT_NAMES or key in BONE)
        add(area, item['id'], dict(item, verified=verified, action=item['id'], scope=item.get('price_scope', LOCAL),
                                   price_field=item.get('price_field'),
                                   effective_on=item.get('effective_on') if iso_day(item.get('effective_on')) else None),
            {key: {'codes': item['collected']} if item['unit'] == '个带价品规码' else {}}
            if key in SHORT_NAMES or key in BONE else {})

    for target, execution in matrix['execution'].items():
        area, round_id = target.split(':')
        entry = matrix['coverage'][round_id]
        item = entry['record']
        category = item.get('price_category') or ROUND_CATEGORIES.get(item['area'])
        if not category or entry['rules_only'] or execution['status'] == LOCAL:
            continue
        verified = (execution['status'] == 'effective' and entry['price_confirmed'] and bool(item['collected']))
        source = dict(scope=entry['scope'], title=f"{item['area']} · {item['title']}", version=item['version'],
                      policy_only=not verified, verified=verified, url=execution['url'],
                      evidence=execution.get('evidence') or item['evidence'], action=target,
                      shared_action=entry['action_id'], shared_evidence=item['evidence'], shared_url=item.get('url') or entry['source'],
                      note=execution.get('note'), shared_note=item['note'],
                      collected=item['collected'] if verified else None, unit=item['unit'],
                      effective_on=execution.get('effective_on'), status='partial' if execution['status']=='partial' else None)
        scoped = {category: {}}
        if verified and round_id in ROUND_LOOKUPS:
            file,kind,version = ROUND_LOOKUPS[round_id]
            if (root / file).is_file():
                counts = lookup_counts(root, file, kind, cached)
                scoped[category] = counts.get(category[:3], {})
                if scoped[category].get('codes'):
                    source.update(file=file, kind=kind, lookup_version=version)
        add(area, round_id, source, scoped)

    for area, source_id, url, proof, category, title, count, field in [
        ('湖北','hubei-batch-11',records['hubei-batch-11']['url'],records['hubei-batch-11']['evidence'],
         'IVD','第 11 批正式阳光挂网 · 体外诊断试剂',3252,'正式挂网企业报价'),
        ('广西','price:广西',None,'docs/省级医用耗材价格公开来源核验.md',
         'IVD','2026 年 1–10 月试剂正式审核通过表',32054,'正式挂网企业报价'),
        ('四川','price:四川',None,'provinces/sichuan-2026-round10/formal-listing-coverage.json',
         'IVD','2026 年第 1–10 批正式挂网 · 体外诊断试剂',22010,'挂网参考价'),
        ('四川','price:四川',None,'provinces/sichuan-2026-round10/formal-listing-coverage.json',
         'C03','2026 年第 1–10 批正式挂网 · 骨科',4994,'挂网参考价'),
        ('西藏','tibet-reference','https://ggfw.ylbzj.xizang.gov.cn/sjstd/publicity/toConnectedProductsList.html',
         'provinces/西藏/official-portal/ivd-README.md',
         'IVD','公开试剂联动目录',111351,'联动参考价'),
    ]:
        add(area, f'verified-{category}', dict(title=title, evidence=proof, url=url, action=source_id,
              verified=True, collected=count, unit='个带价原表行', price_field=field), {category:{}})

    # Keep known non-orthopaedic alliance awards attached to their issuing price table.
    notices = {
        '山西': ('https://ybj.shanxi.gov.cn/xxfb/xxgkml/202406/t20240620_9592177.html',
               '2024-07-20', 'provinces/山西/execution-2024-07/README.md',
               [('IVD',2913,'肾功和心肌酶生化类检测试剂联盟'),('C02',9,'冠脉血管内超声导管联盟'),
                ('C10',157,'血液透析联盟'),('C15',55,'止血材料联盟')]),
        '内蒙古': ('https://ylbzj.nmg.gov.cn/yycgw/ycw_tzgg/ycw_hc/202406/t20240607_2520505.html',
                 '2024-07-01', 'provinces/内蒙古/province-price-coverage/README.md',
                 [('IVD',2913,'肾功和心肌酶生化类检测试剂联盟')]),
    }
    for area,(url,due,proof,entries) in notices.items():
        for category,count,title in entries:
            add(area, f'alliance-2024-{category}', dict(scope='alliance', title=title, url=url, evidence=proof,
                verified=True, effective_on=due, collected=count, unit='条中选价格',
                shared_evidence='provinces/山西/execution-2024-07/README.md' if category=='IVD' else None), {category:{}})

    for area, categories in evidence.items():
        parent = categories.setdefault('C03', [])
        for key in BONE:
            parent.extend(categories.get(key, []))
        categories['C03'] = list(dict.fromkeys(parent))
    if cached != previous:
        with NamedTemporaryFile(mode='w', encoding='utf-8', dir=cache_path.parent, delete=False) as handle:
            temp = Path(handle.name)
            try:
                json.dump(cached, handle, ensure_ascii=False)
                handle.close()
                temp.replace(cache_path)
            finally:
                temp.unlink(missing_ok=True)
    return dict(columns=columns, bone=BONE, evidence=evidence, totals=totals,
                catalogues=catalogues, lookups=lookups)
