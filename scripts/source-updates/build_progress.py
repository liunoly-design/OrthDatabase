"""Rebuild the local collection dashboard from verified archive snapshots."""

from argparse import ArgumentParser
from datetime import datetime
import fcntl
from hashlib import sha256
import json
import os
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.parse import quote, urlsplit
from zoneinfo import ZoneInfo

from orthopedic_delta import config as orthopedic_config, record_progress
from progress_matrix import dashboard_matrix
from province_price_progress import province_price_matrix


HERE = Path(__file__).resolve().parent
DEFAULT_ROOT = HERE.parent if HERE.name == '更新程序' else HERE.parents[1] / '.orth-data'
PROVINCE_REPORT = 'docs/省级医用耗材价格公开来源核验.md'
STATUSES = {'complete', 'partial', 'difference', 'blocked', 'pending', 'archived'}


def load(path):
    return json.loads(path.read_text(encoding='utf-8'))


class Archive:
    def __init__(self, root):
        self.root = root

    def latest(self, pattern):
        paths = sorted(self.root.glob(pattern))
        if not paths:
            raise FileNotFoundError(pattern)
        path = paths[-1]
        return load(path), path.relative_to(self.root).as_posix()

    def evidence_path(self, evidence):
        if evidence.startswith('docs/'):
            target = self.root.parent / evidence
        else:
            target = self.root / evidence
        if not target.is_file() or not target.resolve().is_relative_to(self.root.parent):
            raise ValueError(f'找不到归档证据: {evidence}')
        return target


def row(id, group, area, title, version, official, collected, unit, status, note, evidence, url=None):
    return dict(id=id, group=group, area=area, title=title, version=version,
                official=official, collected=collected, unit=unit, status=status,
                note=note, evidence=evidence, url=url)


def count(value):
    return f'{value:,}'


def date(value):
    return value[:10]


def compared(official, collected):
    if collected == official:
        return 'complete'
    return 'partial' if collected < official else 'difference'


def national(a):
    udi, udi_path = a.latest('udi/public-release-day-*/verified-release-union-audit.json')
    daily, daily_path = a.latest('udi/public-release-day-*/verified-public-checkpoint.json')
    nhsa, nhsa_path = a.latest('nhsa/observed-27-code-coverage.json')
    parent = next(s for s in nhsa['parent_coverage']['statistics'] if s['scope'] == 'all')
    udi_official, udi_local = udi['official_homepage_count'], udi['verified_union_total']
    udi_status = 'complete' if udi_official == udi_local else 'difference'
    rows = [
        row('udi', 'national', '国家药监局', 'UDI 全国去重对账', date(udi['checked_at']), udi_official,
            udi_local, '个 UDI-DI', udi_status,
            f"官网首页报数与本地标识并集对账。XML 原包截至 {udi['zip_coverage_through']}，含 {count(udi['unique_latest_zip'])} 个不同标识。并集另含当日公开查询和 {count(udi['historical_web_only_total'])} 个历史网页标识。",
            udi_path, 'https://udi.nmpa.gov.cn/'),
        row('udi-day', 'national', '国家药监局', 'UDI 当日首次公开查询', daily['publication_date'],
            daily['official_rows'], daily['archived_rows'], '条公开查询记录',
            'complete' if daily['archive_complete'] else 'partial',
            f"已归档 {count(daily['archived_pages'])} / {count(daily['official_pages'])} 页。",
            daily_path, 'https://udi.nmpa.gov.cn/'),
        row('nhsa-27', 'national', '国家医保局', '医保耗材 27 位码', '现行全量品规库', None,
            nhsa['exact_distinct_codes'], '个不同编码', 'partial',
            f"本地综合索引汇集 {len(nhsa['sources'])} 组公开来源，含 {count(nhsa['exact_distinct_c03_codes'])} 个 C03 码。现行全国官方全量和同版报数待取得。",
            nhsa_path, 'https://code.nhsa.gov.cn/'),
        row('nhsa-20', 'national', '国家医保局', '医保耗材 20 位公开月报', '2026 年 10 月维护',
            parent['parents_in_official_20_report'], parent['parents_in_official_20_report'],
            '行分类码', 'complete', '官方 PDF 全部归档，分类层级为 20 位。详见医保编码归档中的原件和 SQLite。',
            'nhsa/README.md', 'https://code.nhsa.gov.cn/toDetail.html?CatalogId=2&infoId=5986'),
    ]
    return rows


def provincial(a, references):
    yn, yn_path = a.latest('provinces/云南/official-listing/directory-????-??-??-audit.json')
    xj, xj_path = a.latest('provinces/xinjiang-public/snapshots/????-??-??-*/public-page-audit.json')
    xj_cross_path = str(Path(xj_path).with_name('prior-snapshots-code-crosscheck.json'))
    xj_cross_file = a.root / xj_cross_path
    xj_history = load(xj_cross_file) if xj_cross_file.is_file() else None
    if xj_history and xj_history['current_verified_rows'] != xj['rows']:
        xj_history = None
    sc, sc_path = a.latest('provinces/sichuan-2023-public/centralized-minimum-prices/audit.json')
    sc_checkpoint, _ = a.latest('provinces/sichuan-2023-public/centralized-minimum-prices/resume-checkpoint-*.json')
    tb, tb_path = a.latest('provinces/西藏/official-portal/consumable-combined-audit.json')
    gz, gz_path = a.latest('provinces/贵州/official-portal-evidence/public-pooled-consumables-*-audit.json')
    gz_diff, gz_diff_path = a.latest('provinces/贵州/2026-12-official-prices/*late-adjustment-26-audit.json')
    nx, nx_path = a.latest('provinces/宁夏/public-adjustments/snapshots/*/audit.json')
    bj, bj_path = a.latest('provinces/北京/official-open-data/recheck-*/audit.json')
    preview = load(a.root / 'provinces/北京/official-open-data/public-preview-audit.json')
    hb, hb_path = a.latest('provinces/湖北/2026-12-04-sunshine-execution/audit.json')
    yc, yc_path = a.latest('nhsa/additional/yichang-open-consumables/authorized-csv-export-http-recheck-*.json')
    shanxi, shanxi_path = a.latest('provinces/山西/official-portal/price-audit.json')
    total = sc_checkpoint['totals']
    rows = [
        row('yunnan-directory', 'province', '云南', '医保网厅公开挂网目录', date(yn['first_retrieved_at']),
            yn['official_total'], yn['rows'], '行挂网记录', 'complete' if yn['complete'] else 'partial',
            f"{count(yn['archived_pages'])} 页。{count(yn['positive_price'])} 行为正数挂网价，{count(yn['zero_price'])} 行原字段为零。",
            yn_path, yn['official_entry']),
        row('xinjiang-current', 'province', '新疆', '阳光挂网产品清单', f"官网 {count(xj['official_query_reported_total'])} 条快照",
            xj['official_query_reported_total'], xj['rows'], '个品规', 'complete' if xj['complete'] else 'partial',
            f"同版已核第 {count(xj['first_page'])}–{count(xj['last_page'])} 页。"
            + (f"下一续采点第 {count(xj['next_page'])} 页；前段仍需按同版核验。" if xj['next_page'] else '同版页段见审计。'),
            xj_path, xj['url']),
        row('sichuan-reference-2023', 'province', '四川', '集中最低参考价十张公示及正式表', '2023 年批次',
            total['official_rows'], sc['total_source_rows'], '个来源行',
            compared(total['official_rows'], sc['total_source_rows']),
            f"{count(total['saved_pages'])} / {count(total['official_pages'])} 页。来源行包含公示和正式两个阶段，以及无金额行。",
            sc_path),
        row('tibet-reference', 'province', '西藏', '公开联动参考价目录', date(tb['checked_at']),
            tb['main_scope_official_total'], tb['main_scope_rows'], '个记录',
            compared(tb['main_scope_official_total'], tb['main_scope_rows']),
            f"{count(tb['main_scope_positive_prices'])} 条有正数参考价，{count(tb['main_scope_missing_prices'])} 条原响应未列金额。",
            tb_path, 'https://ggfw.ylbzj.xizang.gov.cn/hcstd/publicity/toConnectedProductsList.html'),
        row('guizhou-pooled', 'province', '贵州', '公开集采耗材目录', date(gz['checked_at']),
            gz['official_total'], gz['rows'], '条目录记录', 'complete' if gz['complete'] else 'partial',
            f"{gz['archived_pages']} 页，品规码逐条唯一。这一项统计目录记录。",
            gz_path, gz['source']),
        row('guizhou-26', 'province', '贵州', '第 26 批正式挂网调价', '2026 年第 26 批',
            gz_diff['official_notice_rows'], gz_diff['attachment_row_count'], '条调价记录',
            'complete' if gz_diff['remaining_difference'] == 0 else 'difference',
            '以官方通知报数对照官方附件业务行，核验保留两份证据。', gz_diff_path),
        row('ningxia-adjustment', 'province', '宁夏', '公开耗材调价目录', date(nx['confirmed_date_range'][-1]),
            nx['reported_rows'], nx['unique_adjustment_ids'], '条调价记录',
            compared(nx['reported_rows'], nx['unique_adjustment_ids']),
            f"{count(nx['rows_with_both_prices'])} 条同时列出两项价格，按包装单位。",
            nx_path, nx['source']),
        row('beijing-download', 'province', '北京', '国家集采北京中选产品开放数据', bj['detail']['时间范围'],
            int(bj['detail']['资源记录数']), bj['full_dataset_independently_verified_rows'],
            '条目录记录', 'blocked', f"多种导出跳转统一登录。官网预览图仅核验 {preview['verified_preview_price_rows']} 条价格样例。",
            bj_path, preview['dataset']),
        row('hubei-batch-11', 'province', '湖北', '第 11 批正式阳光挂网', '2026 年第 11 批',
            hb['announced_count_check']['announced'][0], hb['announced_count_check']['actual'][0], '条企业报价',
            compared(hb['announced_count_check']['announced'][0], hb['announced_count_check']['actual'][0]),
            '含耗材和体外诊断试剂，附件与正式公告报数一致。', hb_path, hb['notice_url']),
        row('shanxi-public-prices', 'province', '山西', '省药械采购网公开工作簿', '已核公开原件',
            None, shanxi['total']['positive_price_rows'], '个正数金额来源行', 'archived',
            '这批 620 个带价行均列非 C03 的 27 位耗材码。人工关节、脊柱及创伤另有专项执行原件。',
            shanxi_path, 'http://www.sxyxcg.com/#/drug-announcement?show=notice'),
    ]
    yc_titles = {1001438: '宜昌耗材编码开放目录', 1001434: '宜昌耗材与服务对应关系'}
    for result in yc['results']:
        dataset = result['dataset_id']
        rows.append(row(f'yichang-{dataset}', 'province', '湖北', yc_titles[dataset], date(yc['checked_at']),
                        result['advertised_rows_at_prior_live_check'], None, '条目录记录', 'blocked',
                        f"最近一次官方 CSV 返回 {count(result['bytes'])} 字节，实际行数和支付标准待核验。",
                        yc_path, result['catalogue_url']))

    dynamic = {'云南': yn['positive_price'], '西藏': tb['main_scope_positive_prices'],
               '新疆': xj_history['cross_snapshot_distinct_codes'] if xj_history else None}
    for area, (title, number, unit, evidence, *note) in references.items():
        number = dynamic.get(area, number)
        if area == '新疆' and not xj_history:
            continue
        if area == '新疆':
            evidence = xj_cross_path
        rows.append(row(f'province-{area}', 'province', area, title, '已核归档', None, number, unit,
                        'archived', note[0] if note else '此项为已核的指定来源或批次。', evidence or PROVINCE_REPORT))
    return rows


def categories(references):
    return [row(id, 'category', area, title, version, official, collected, unit, status, note, evidence,
                urls[0] if urls else None)
            for id, area, title, version, official, collected, unit, status, note, evidence, *urls in references]


def read_rows(archive, reference):
    rows = national(archive) + provincial(archive, reference['provinces']) + categories(reference['categories'])
    orthopedics = orthopedic_config()
    all_rows = {r['id']: r for r in rows}
    if len(rows) != len(all_rows):
        raise ValueError('重复的进度项目 ID')
    for file in sorted((archive.root / '进度核验').glob('*.json')):
        item = load(file)
        if item['id'] != file.stem:
            raise ValueError(f'{file.name} 的文件名与项目 ID 不一致')
        all_rows[item['id']] = item
    for item in all_rows.values():
        spec = orthopedics.get(item['id'])
        if spec and item['group'] == 'category':
            delta = record_progress(archive.root, item['id'], spec)
            for key in ('official', 'collected', 'unit', 'status', 'note', 'evidence'):
                if key in delta['verification']:
                    item[key] = delta['verification'][key]
            item['delta'] = delta
        if item['group'] not in {'national', 'province', 'category'} or item['status'] not in STATUSES:
            raise ValueError(f"{item['id']} 的分组或状态无效")
        for key in ('official', 'collected'):
            value = item[key]
            if value is not None and (type(value) is not int or value < 0):
                raise ValueError(f"{item['id']} 的数量无效: {key}")
        if item['status'] == 'complete' and (item['official'] is None or item['official'] != item['collected']):
            raise ValueError(f"{item['id']} 需要对齐的官方和采集数量")
        if item.get('url') and urlsplit(item['url']).scheme not in {'https', 'http'}:
            raise ValueError(f"{item['id']} 的官网链接无效")
    return list(all_rows.values())


def relative_link(target, output):
    return quote(os.path.relpath(target, output.parent))


def load_dashboard(root):
    archive = Archive(root)
    template = (HERE / 'progress_dashboard.html.in').read_text(encoding='utf-8')
    rows = read_rows(archive, load(HERE / 'progress_reference.json'))
    matrix = dashboard_matrix(root, rows)
    matrix['province_price'] = province_price_matrix(root, rows, matrix)
    return archive, template, rows, matrix


def compose_page(archive, template, rows, matrix, href, token=''):
    def linked(row):
        result = dict(row, href=href(archive.evidence_path(row['evidence'])))
        if (delta := row.get('delta')) is not None:
            ui = {key: delta[key] for key in ('gap', 'last')}
            ui['sources'] = [linked(source) for source in delta['sources']]
            ui['attachments'] = [linked(dict(item, evidence=item['file'])) for item in delta['attachments']
                                 if (archive.root / item['file']).is_file()]
            for name in ('log', 'verified_log'):
                if delta[name]:
                    ui[name] = href(archive.evidence_path(delta[name]))
            result['delta'] = ui
        return result

    entries = [linked(row) for row in rows]
    cells = {key: linked(row) for key, row in matrix['cells'].items()}
    coverage = {key: dict(spec, record=linked(spec['record'])) for key, spec in matrix['coverage'].items()}
    execution = {key: linked(item) if item.get('evidence') else item
                 for key, item in matrix['execution'].items()}
    province = matrix['province_price']
    def price_linked(item):
        result = linked(item)
        if item.get('shared_evidence'):
            result['shared_href'] = href(archive.evidence_path(item['shared_evidence']))
        if item.get('normalizer'):
            result['normalizer_href'] = href(archive.evidence_path(item['normalizer']))
        return result

    catalogues = {region: {key: price_linked(item) for key, item in items.items()}
                  for region, items in province['catalogues'].items()}
    totals = {region: linked(item) for region, item in province['totals'].items()}
    actions = {key: dict(action, href=href(archive.evidence_path(action['program'])),
                         implementation_href=href(archive.evidence_path(action['implementation'])))
               for key, action in matrix['actions'].items()}

    def encode(value):
        return json.dumps(value, ensure_ascii=False, separators=(',', ':')).replace('<', '\\u003c')

    page = template.replace('/* PROGRESS_DATA */', encode(entries))
    coverage_href = href(archive.evidence_path(matrix['coverage_evidence']))
    price_view = {key: province[key] for key in ('columns', 'bone', 'evidence')}
    page = page.replace('/* MATRIX_DATA */', encode(dict(matrix, cells=cells, actions=actions,
                                                         province_price=dict(price_view, catalogues=catalogues, totals=totals),
                                                         coverage=coverage, execution=execution, coverage_href=coverage_href)))
    page = page.replace('PROGRESS_TOKEN', token)
    page = page.replace('PROGRESS_ARCHIVE_LINK', href(archive.root / 'README.md'))
    return page.replace('PROGRESS_UPDATE_LINK', href(archive.root / '更新程序/README.md'))


def write_dashboard(output, model, timestamp):
    page = compose_page(*model, href=lambda path: relative_link(path, output))
    digest = sha256(page.encode()).hexdigest()
    marker = f'<!-- data-sha256:{digest} -->'
    if output.is_file() and marker in output.read_text(encoding='utf-8'):
        return
    page = page.replace('<!-- DATA_SHA -->', marker).replace('PROGRESS_TIMESTAMP', timestamp)
    with NamedTemporaryFile(mode='w', encoding='utf-8', dir=output.parent, delete=False) as stream:
        temp = Path(stream.name)
        try:
            stream.write(page)
            stream.close()
            os.replace(temp, output)
        finally:
            temp.unlink(missing_ok=True)


def render(root):
    output = root / '进度看板' / 'index.html'
    output.parent.mkdir(exist_ok=True)
    with (output.parent / '.build.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        model = load_dashboard(root)
        now = datetime.now(ZoneInfo('Asia/Shanghai')).isoformat(timespec='seconds')
        targets = [output]
        source_dir = root.parent / 'scripts/source-updates'
        if root.name == '.orth-data' and (source_dir / 'progress_dashboard.html.in').is_file():
            targets.append(source_dir / 'progress_dashboard.html')
        installed = root / '更新程序'
        if (installed / 'progress_dashboard.html.in').is_file():
            targets.append(installed / 'progress_dashboard.html')
        for target in targets:
            write_dashboard(target, model, now)
    return output


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('--data-root', type=Path, default=DEFAULT_ROOT)
    args = parser.parse_args()
    print(render(args.data_root.resolve()))


if __name__ == '__main__':
    main()
