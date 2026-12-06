"""Generate one local executable for every configured or evidenced publisher."""

from argparse import ArgumentParser
from collections import defaultdict
import csv
import json
import os
from pathlib import Path
import re
from urllib.parse import urlsplit

from build_progress import render as render_progress
from update_source import origin, portable_url


HERE = Path(__file__).resolve().parent
PROJECT = HERE.parents[1]
SECTIONS = ('udi', 'nhsa', 'national', 'provinces')
EXCLUDED_DIRS = {'.venv', 'venv', 'site-packages', '__pycache__', 'node_modules', '更新程序'}
NON_GOV_OFFICIAL = set('''
attach.gsei.com.cn fuwu.xjylbz.cn ggfw.ynylbz.cn gwt.xjbtylbz.cn hbyxjzcg.cn hc.tjmpc.cn manage.gsei.com.cn tps.xjylbz.cn
ljsca.shggzy.com np.pthczb.com sxsyxcg.sxggzyjy.cn wb.njyb.org.cn www.ahyycg.cn
www.dazhoudata.cn www.gdmede.com.cn www.ggzyyth.jl.cn www.gsei.com.cn www.gxgpo.com gpo.gzggzy.cn
www.hbyxjzcg.cn www.lnypcg.com.cn www.scyxzbcg.cn www.smpaa.cn www.sxyxcg.com
www.szexgrp.com www.szftzy.cn www.szggzy.com www.tjmpc.cn www.yjsds.com www.ynyyzb.com.cn
ypzb2015gs.lnypcg.com.cn yyhc.szggzy.com
fyy.sdfyy.cn gz.zbzxyy.com sah.sdfmu.edu.cn www.fjsnasyy.cn www.gydey.cn www.jnsszjgyy.net www.jxsjjxyfsyy.cn www.layy.cn www.lysdsrmyy.cn
www.aqsygjy.com www.bawjxt.net www.byyfy.net www.es9e.cn www.fshtcm.com.cn www.jney.com.cn www.jsczsy.cn www.qdby.com www.qdnzrmyy.cn www.qdslyy.cn www.zjqzsy.cn
www.nydyrmyy.cn www.nyyfy.cn www.qls120.com www.snd-yy.com www.sph.com.cn www.sydzyy.com.cn www.tlfybj.com www.tsrmyy.cn www.wztlyy120.com
www.gpsrmyy1937.com oss.gpsrmyy1937.com www.gec123.com www.zjszsyy.com.cn www.zy91.com www.xhhos.com www.plap.mil.cn
www.lcsgkyy.com lyszxyy.com.cn www.lyszxyy.com.cn
www.wzeye.cn www.xasdjyy.cn www.xjefy.cn www.xmsetyy.com www.xn--gmqr3i68juyaffp44fww1e.cn www.xtsrmyy.com.cn www.zjxqyy.com www.zyyfy.com www1.hkexnews.hk
disc.static.szse.cn tradingsite.oss-cn-hangzhou.aliyuncs.com www.bse.cn zcy-gov-open-doc.oss-cn-north-2-gov-1.aliyuncs.com
'''.split())
LINK = re.compile(r'\[([^\]\n]+)\]\((https?://[^\s<>]+?)\)')
EVIDENCE_FILES = re.compile(r'(?:^|[-_])(?:sources?|downloads?|manifest|notice-attachments|publication-metadata)\.json$')
MAX_EVIDENCE_BYTES = 2 * 1024**2
LAUNCHER = '''#!/usr/bin/env python3
"""Update one source registered in the local archive."""
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from update_source import main

if __name__ == '__main__':
    raise SystemExit(main({source_id!r}))
'''


def tsv(path):
    with path.open(encoding='utf-8', newline='') as stream:
        yield from csv.DictReader(stream, delimiter='\t')


def source_row(source_id, label, mode, seed):
    return dict(id=source_id, label=label, mode=mode, urls=[seed], allowed_urls=[],
                evidence=[], native=[], known_links=[])


def trusted(url):
    address = portable_url(url)
    host = address.hostname
    if host == 'eos.xb-cloud.com':
        return address.port == 11443 and address.path.startswith('/obs-qsyzw-ggjyzx-02/one-net-prod/')
    return host.endswith(('.gov.cn', '.gov.hk', '.gov.mo', '.gov')) or host in NON_GOV_OFFICIAL


def evidence_urls(doc):
    if isinstance(doc, str) and doc.startswith(('https://', 'http://')):
        if not re.search(r'\s', doc):
            yield '', doc
    elif isinstance(doc, dict):
        label = next((doc[key] for key in ('title', 'label', 'name') if isinstance(doc.get(key), str)), '')
        for value in doc.values():
            for detail, url in evidence_urls(value):
                yield detail or label, url
    elif isinstance(doc, list):
        for value in doc:
            yield from evidence_urls(value)


def read_evidence(root):
    for section in SECTIONS:
        for directory, dirs, names in os.walk(root / section):
            dirs[:] = sorted(set(dirs) - EXCLUDED_DIRS)
            for name in sorted(names):
                path = Path(directory) / name
                if name == 'README.md':
                    lines = LINK.findall(path.read_text(encoding='utf-8', errors='replace'))
                elif EVIDENCE_FILES.search(name) and path.stat().st_size <= MAX_EVIDENCE_BYTES:
                    try:
                        lines = list(evidence_urls(json.loads(path.read_text(encoding='utf-8'))))
                    except (ValueError, UnicodeError):
                        continue
                else:
                    continue
                relative = str(path.relative_to(root))
                for label, url in lines:
                    try:
                        if trusted(url):
                            yield label.strip(), url, relative
                    except ValueError:
                        continue


def curated(root):
    records = {}
    for row in tsv(HERE / 'channels.tsv'):
        ident = row['id']
        if ident in records or not re.fullmatch(r'[a-z0-9]+(?:-[a-z0-9]+)*', ident):
            raise ValueError(f'Invalid or duplicate source ID: {ident}')
        if row['mode'] not in ('public', 'specialized', 'manual'):
            raise ValueError(ident)
        portable_url(row['url'])
        source = source_row(ident, row['label'], row['mode'], row['url'])
        if row['notice_regex']:
            re.compile(row['notice_regex'])
            source['notice_regex'] = row['notice_regex']
        if not (root / row['evidence']).is_file():
            raise FileNotFoundError(row['evidence'])
        source['evidence'].append(row['evidence'])
        records[ident] = source
    for row in tsv(HERE / 'native.tsv'):
        source = records[row.pop('id')]
        row['args'] = json.loads(row['args'])
        path = (HERE / row['script'].split('/')[-1] if row['script'].startswith('更新程序/')
                else root / row['script'])
        if not path.is_file():
            raise FileNotFoundError(f'{source["id"]}: {path}')
        source['native'].append(row)
    for row in tsv(HERE / 'allowed.tsv'):
        portable_url(row['url'])
        records[row['id']]['allowed_urls'].append(row['url'])
    return records


def publisher_id(host, port):
    slug = re.sub(r'[^a-z0-9]+', '-', host.lower()).strip('-')
    return f'publisher-{slug}-{port}' if port not in (80, 443) else f'publisher-{slug}'


def all_sources(root):
    entries = curated(root)
    by_host = defaultdict(list)
    for source in entries.values():
        host, port = origin(source['urls'][0])
        by_host[host, None if port in (80, 443) else port].append(source)
    known_urls = defaultdict(dict)
    runtime_aliases = defaultdict(dict)
    provenance = defaultdict(set)
    for label, url, path in read_evidence(root):
        server, port = origin(url)
        key = server, None if port in (80, 443) else port
        matches = by_host.get(key)
        if not matches:
            ident = publisher_id(server, port)
            if ident not in entries:
                entries[ident] = source_row(ident, f'{server} 官方出处', 'manual', url)
            matches = [entries[ident]]
        if len(matches) > 1:
            related = [s for s in matches if path in s['evidence'] or url in s['urls']
                       or (s.get('notice_regex') and re.search(s['notice_regex'], url))]
            if related:
                matches = related
        for source in matches:
            ident = source['id']
            provenance[ident].add(path)
            original = known_urls[ident].setdefault(url, {'url': url, 'label': label, 'evidence': path})
            if not original['label'] and label:
                known_urls[ident][url] = {'url': url, 'label': label, 'evidence': path}
            runtime_aliases[ident].setdefault(origin(url), url)
    for ident, source in entries.items():
        source['evidence'] = sorted(set(source['evidence']) | provenance[ident])
        source['known_links'] = len(known_urls[ident])
        known_origins = {origin(url) for url in [*source['urls'], *source['allowed_urls']]}
        source['allowed_urls'].extend(url for address, url in runtime_aliases[ident].items()
                                      if address not in known_origins)
    return dict(sorted(entries.items())), {key: list(entries.values()) for key, entries in known_urls.items()}


def atomic_write(target, value):
    if target.is_file() and target.read_text(encoding='utf-8') == value:
        return
    temporary = target.with_suffix(target.suffix + '.tmp')
    temporary.write_text(value, encoding='utf-8')
    temporary.replace(target)


def build(root):
    records, known = all_sources(root)
    target = root / '更新程序'
    programs = target / 'sources'
    programs.mkdir(parents=True, exist_ok=True)
    for file in ('update_source.py', 'update_udi.py', 'README.md',
                 'build_progress.py', 'progress_dashboard.html.in', 'progress_reference.json',
                 'progress_matrix.py', 'progress_matrix.json', 'procurement_execution.json',
                 'province_price_progress.py', 'serve_progress.py',
                 'orthopedic_delta.py', 'orthopedic_updates.json'):
        atomic_write(target / file, (HERE / file).read_text(encoding='utf-8'))
    manifest = json.dumps(records, indent=2, ensure_ascii=False) + '\n'
    atomic_write(target / 'sources.json', manifest)
    manifest = json.dumps(known, indent=2, ensure_ascii=False) + '\n'
    atomic_write(target / '已知发布链接.json', manifest)
    listing = ['# 各来源更新程序', '', '[使用说明](README.md) · [完整来源索引](sources.json) · '
               '[归档记录中的官方出处](已知发布链接.json)', '',
               '| 来源 | 方式 | 更新程序 | 已归档出处链接 |', '| --- | --- | --- | ---: |']
    modes = {'public': '公开栏目和附件', 'specialized': '专项采集或验证', 'manual': '官方链接或手工导入'}
    for source_id, source in records.items():
        script = programs / f'{source_id}.py'
        atomic_write(script, LAUNCHER.format(source_id=source_id))
        script.chmod(0o755)
        listing.append(f'| {source["label"]} | {modes[source["mode"]]} | '
                       f'[{script.name}](sources/{script.name}) | {source["known_links"]} |')
    atomic_write(target / '来源清单.md', '\n'.join(listing) + '\n')
    print(f'{len(records)} programs in {programs}, {sum(len(items) for items in known.values())} source-link references')


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('--data-root', type=Path, default=PROJECT / '.orth-data')
    args = parser.parse_args()
    root = args.data_root.resolve()
    build(root)
    print(render_progress(root))


if __name__ == '__main__':
    main()
