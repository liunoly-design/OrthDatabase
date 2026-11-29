"""Read verified provincial archives and prepare Task 14 manifests in an empty directory."""
from argparse import ArgumentParser
from collections import Counter
from contextlib import closing
from decimal import Decimal
from hashlib import sha256
from html.parser import HTMLParser
from itertools import groupby
from pathlib import Path
from shutil import copyfile
from zipfile import ZipFile
import json
import re
import sqlite3


TIBET = 'https://ggfw.ylbzj.xizang.gov.cn/hcstd/publicity/toConnectedProductsList.html'
XINJIANG = 'https://fuwu.xjylbz.cn/hallEnter/#/search/DrugMcs'
CHONGQING = '2024-07-23-13395212'
TIBET_ID = 'tibet-2026-11-29-reference'


def json_text(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'))


def digest(value):
    return sha256(value).hexdigest()


def hash_file(path):
    with path.open('rb') as handle:
        checksum = sha256()
        for block in iter(lambda: handle.read(1024 * 1024), b''):
            checksum.update(block)
        return checksum.hexdigest()


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read_only(path):
    return closing(sqlite3.connect(path.as_uri() + '?mode=ro&immutable=1', uri=True))


def price_scope(region, series, kind, amount_fields, label_fields, observed_on=None, **terms):
    return dict(region=region, series=series, kind=kind, currency='CNY', serviceFee='unknown',
                effect='observed', observedOn=observed_on, amountFields=amount_fields,
                labelFields=label_fields) | terms


def record(position, key, fields, issue=None):
    row = dict(position=position, key=key, fields=fields)
    if issue:
        row['issue'] = issue
    return row


def write_manifest(out, release, name, publisher, version, url, notice, scope, first, last, counts, sample):
    original = out / name
    records = out / (release + '.ndjson')
    manifest = dict(format='orth-stream-intake/1', parserVersion='provincial-price-archive/1',
                    source=dict(name=name, publisher=publisher, version=version, url=url, notice=notice,
                                sha256=hash_file(original)),
                    shard=dict(id=release, first=first, last=last),
                    records=dict(name=records.name, sha256=hash_file(records)), provincialPrice=scope)
    path = out / (release + '.json')
    path.write_text(json_text(manifest) + '\n')
    return dict(manifest=path.name, source=manifest['source'], records=manifest['records'],
                first=first, last=last, counts=counts, samples=sample)


def build_tibet(root, out):
    source = root / 'tibet-consumable-reference-combined.sqlite3'
    archive = TIBET_ID + '.zip'
    amount_names = ['linkageReferencePrice', '联动参考价']
    counts = Counter()
    examples = {}
    seen = set()
    with (read_only(source) as catalogue, read_only(root / 'tibet-reference-prices.sqlite3') as browser,
          read_only(root / 'official-api/hcstd/reference-prices.sqlite3') as standard,
          read_only(root / 'official-api/hcstd/reference-prices-2000.sqlite3') as wide,
          read_only(root / 'official-api/hcstd/reference-prices-10000.sqlite3') as extra_wide,
          ZipFile(out / archive, 'w') as pack, (out / (TIBET_ID + '.ndjson')).open('w') as stream):
        api_indexes = {100: standard, 2000: wide, 10000: extra_wide}
        rows = catalogue.execute("""
           SELECT origin_file, source_page, ordinal, record_id, decimal_yuan, source_row_metadata
           FROM listing WHERE scope='all' ORDER BY ordinal
        """)
        for (member, page), indexed in groupby(rows, key=lambda row: row[:2]):
            raw = (root / member).read_bytes()
            indexed = list(indexed)
            data = json.loads(raw, parse_float=Decimal)
            if member.startswith('browser-pages/'):
                size = data['size']
                stored, = browser.execute("SELECT records_sha256 FROM source_page WHERE scope='all' AND page=? AND path=?",
                                          (page, member)).fetchone()
                require(stored == data['rows_sha256'] == digest(json_text(data['rows']).encode()), member)
                require(data['page'] == page and data['total'] == 508859 and data['headers'][-1] == amount_names[1], member)
            else:
                size = data['maxResults']
                stored, = api_indexes[size].execute('SELECT sha256 FROM source_page WHERE page=? AND path=?',
                    (page, member.removeprefix('official-api/hcstd/'))).fetchone()
                require(digest(raw) == stored and data['page'] == page and data['records'] == 508859, member)
            pack.writestr(member, raw)
            counts['members'] += 1
            for _, _, ordinal, key, expected, metadata in indexed:
                require(ordinal == counts['rows'] + 1 and key not in seen, f'{member} #{ordinal}')
                seen.add(key)
                row = ordinal - (page - 1) * size
                require(1 <= row <= len(data['rows']), f'{member} #{row}')
                item = data['rows'][row - 1]
                if member.startswith('browser-pages/'):
                    names = ['序号', *data['headers']]
                    fields = list(zip(names, item['cells'], strict=True))
                    fields += [('原表提示·' + label, value) for label, value in zip(names, item['titles'], strict=True)
                               if value and value != dict(fields)[label]]
                    amount = item['cells'][-1]
                    require(key == item['record_id'] and str(ordinal) == item['cells'][0] and
                            item['titles'] == json.loads(metadata), f'{member} #{row}')
                else:
                    fields = [(field, '' if value is None else str(value)) for field, value in item.items()]
                    amount = item.get(amount_names[0])
                    require(key == item['procurecatalogId'] and json.loads(json.dumps(item, default=str)) == json.loads(metadata),
                            f'{member} #{row}')
                comparable = None if amount in (None, '') else Decimal(amount)
                require(comparable == (Decimal(expected) if expected else None) and
                        (comparable is None or comparable > 0), f'{member} #{row}: amount')
                counts['rows'] += 1
                counts['positive' if comparable is not None else 'missing'] += 1
                line = record(dict(member=member, record=row), key, fields,
                              '原响应未列金额' if comparable is None else None)
                stream.write(json_text(line) + '\n')
                if ordinal in (1, 6401, 17501, 190701, 242001, 508859) or 'first_missing' not in examples and comparable is None:
                    sample_key = 'first_missing' if comparable is None and 'first_missing' not in examples else str(ordinal)
                    examples[sample_key] = dict(ordinal=ordinal, key=key, member=member, record=row,
                                                member_sha256=digest(raw), amount=None if amount is None else str(amount))
    require((counts['rows'], counts['positive'], counts['missing']) == (508859, 408500, 100359), counts)
    scope = price_scope('西藏', '医用耗材联动参考价公开目录', 'reference', amount_names,
                        ['单件产品名称', 'productName'], '2026-11-29')
    return write_manifest(out, TIBET_ID, archive, '西藏自治区药品采购服务管理中心', '2026-11-28至29-508859', TIBET,
        'https://ggfw.ylbzj.xizang.gov.cn/webPortal/detail.html?infoId=21632&CatalogId=27', scope, 1, counts['rows'],
        counts, examples)


def build_xinjiang(root, out, date, total, first_page, last_page):
    release = f'xinjiang-{date}-{total}'
    scope = price_scope('新疆', '耗材阳光挂网公开目录', 'listing', ['挂网价格'], ['产品名称'], date)
    counts = Counter()
    examples = {}
    edges = {}
    with (read_only(root / 'public-listing.sqlite3') as db, ZipFile(out / (release + '.zip'), 'w') as pack,
          (out / (release + '.ndjson')).open('w') as stream):
        for page in range(first_page, last_page + 1):
            member = f'public-pages/{page:05d}.json'
            raw = (root / member).read_bytes()
            data = json.loads(raw)
            indexed = db.execute("""
                SELECT serial, product, registration_number, code_27, registration_name, specification, model,
                    listing_price, manufacturer, agent, project, accompanying_service_price
                FROM listed_product WHERE page=? ORDER BY serial
            """, (page,)).fetchall()
            page_meta = db.execute("SELECT first_row,last_row,rows_sha256,total FROM source_page WHERE page=?", (page,)).fetchone()
            require((data['first'], data['last'], data['rows_sha256'], total) == page_meta and data['total'] == total
                    and data['page'] == page and data['rows_sha256'] == digest(json_text(data['rows']).encode())
                    and len(data['rows']) == 50 and data['headers'][7] == '挂网价格', member)
            require([(int(row[0]), *row[1:]) for row in data['rows']] == indexed, member)
            pack.writestr(member, raw)
            counts['members'] += 1
            if page in (first_page, last_page):
                edges[page] = data['rows']
                first = data['rows'][0]
                examples[str(page)] = dict(member=member, member_sha256=digest(raw), record=1, ordinal=first[0],
                                           key=first[3], amount=first[7], accompanying_service_fee=first[11])
            for index, cells in enumerate(data['rows'], 1):
                require(int(cells[0]) == (page - 1) * 50 + index and re.fullmatch(r'C\d{26}', cells[3])
                        and Decimal(cells[7]) > 0, f'{member} #{index}')
                counts['rows'] += 1
                counts['positive'] += 1
                counts['C03'] += cells[3].startswith('C03')
                fields = list(zip(data['headers'], cells, strict=True))
                stream.write(json_text(record(dict(member=member, record=index), cells[3], fields)) + '\n')
    report = write_manifest(out, release, release + '.zip', '新疆维吾尔自治区医疗保障局', f'{date}-{total}', XINJIANG,
        'https://ylbzj.xinjiang.gov.cn/ylbzj/ybdt/202309/43d43074fd924023acf7e14b05361c2e.shtml', scope,
        (first_page - 1) * 50 + 1, last_page * 50, counts, examples)
    return report, edges[first_page], edges[last_page]


class HtmlTable(HTMLParser):
    def __init__(self):
        super().__init__()
        self.tables = []
        self.text = []
        self.cell = None

    def handle_starttag(self, tag, _attrs):
        if tag == 'table':
            self.tables.append([])
        if tag == 'tr':
            self.tables[-1].append([])
        if tag in ('td', 'th'):
            self.cell = []
        if tag == 'br' and self.cell is not None:
            self.cell.append(' ')

    def handle_endtag(self, tag):
        if tag in ('td', 'th') and self.cell is not None:
            self.tables[-1][-1].append(''.join(self.cell).strip())
            self.cell = None

    def handle_data(self, data):
        self.text.append(data)
        if self.cell is not None:
            self.cell.append(data)


def build_chongqing(root, out):
    manifest = json.loads((root / 'sources.json').read_text())
    basis = '本通知自2024年8月20日起实施。采购周期内如遇国家政策调整，按相关规定执行。'
    scope = price_scope('重庆', '2024省际联盟骨科创伤接续采购', 'award', ['中选价格 （元）'],
                        ['一级目录', '二级目录', '材质', '申报企业'], effect='effective', effectiveFrom='2024-08-20',
                        effectiveThrough='2026-08-19', serviceFee='included', basis=basis)
    results = []
    for variant in ('trauma', 'trauma-wap'):
        meta = manifest[variant]
        release = 'chongqing-' + variant
        source = root / meta['file']
        require(hash_file(source) == meta['sha256'], str(source))
        copyfile(source, out / (release + '.html'))
        html = HtmlTable()
        html.feed(source.read_text())
        text = re.sub(r'\s+', '', ''.join(html.text))
        require(all(fragment in text for fragment in [basis, '采购周期为2年',
                '结算价格包括产品价格与伴随服务价格']), str(source))
        table, = html.tables
        headers = table[0]
        require(headers == ['一级目录', '二级目录', '材质', '申报企业', '中选价格 （元）'], headers)
        with read_only(root / 'chongqing-official-prices.sqlite3') as db:
            rows = list(db.execute("""
                SELECT category_1,category_2,material,company,source_price FROM trauma_2024 ORDER BY html_table_row
            """))
        require(len(rows) == 215 and [tuple(map(lambda v: re.sub(r'\s+', '', v), row)) for row in table[1:]] == rows, str(source))
        with (out / (release + '.ndjson')).open('w') as stream:
            for n, cells in enumerate(table[1:], 2):
                key = 'cq-trauma:' + digest(json_text(rows[n - 2][:4]).encode())
                position = dict(sheet='附件1（HTML 表1）', row=n, cell=f'E{n}')
                stream.write(json_text(record(position, key, list(zip(headers, cells, strict=True)))) + '\n')
        results.append(write_manifest(out, release, release + '.html', '重庆市医疗保障局', CHONGQING, meta['url'],
            manifest['trauma']['url'], scope, 2, len(table), dict(rows=len(rows), positive=len(rows)),
            {'first': dict(row=2, cell='E2', amount=rows[0][4], subject=rows[0][:4])}))
    return results


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('provinces', type=Path)
    parser.add_argument('out', type=Path)
    args = parser.parse_args()
    root, out = args.provinces.resolve(), args.out.resolve()
    require(not out.is_relative_to(root), '输出必须位于独立目录')
    out.mkdir(parents=True, exist_ok=True)
    require(not any(out.iterdir()), '输出目录必须为空')
    tibet = build_tibet(root / '西藏/official-portal', out)
    xinjiang = root / 'xinjiang-public'
    a, _, a_end = build_xinjiang(xinjiang, out, '2026-11-28', 821745, 1, 1220)
    b, b_first, b_end = build_xinjiang(xinjiang / 'snapshots/2026-11-28-821742', out, '2026-11-28', 821742, 1220, 1260)
    c, c_first, _ = build_xinjiang(xinjiang / 'snapshots/2026-11-29-821740', out, '2026-11-29', 821740, 1260, 4100)
    require(a_end == b_first and b_end == c_first, '新疆跨版边界页原始字段不一致')
    report = dict(batches=[tibet, a, b, c, *build_chongqing(root / '重庆/耗材价格原件', out)],
                  xinjiang_matching_boundary_rows=100)
    (out / 'readback.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
    print(out / 'readback.json')


if __name__ == '__main__':
    main()
