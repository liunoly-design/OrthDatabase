"""Archive incremental official attachments for one orthopedic procurement project."""

from argparse import ArgumentParser
from datetime import datetime
import fcntl
import json
from pathlib import Path
import re
import secrets
import subprocess
from tempfile import NamedTemporaryFile
from urllib.error import HTTPError
from urllib.parse import quote, urldefrag, urljoin, urlsplit
from zipfile import BadZipFile
from zoneinfo import ZoneInfo

from update_source import SourceArchive, advertised_format, digest_file, origin, verify_format


HERE = Path(__file__).resolve().parent
ARCHIVE = Path('national/orthopedic-increments')
LABELS = {'added': '采到新附件，待明细核验', 'no_change': '公开入口无新附件',
          'partial': '本次有来源待复查', 'blocked': '官方入口受限',
          'portal': '已查官方公告 · 整版需招采权限', 'verified': '已读取明细核验记录'}
ARCHIVE_FORMATS = {'.xls', '.xlsx', '.zip', '.rar', '.7z', '.doc', '.docx', '.pdf', '.csv', '.tsv'}


def read(path, default=None):
    if default is not None and not path.exists():
        return default
    return json.loads(path.read_text(encoding='utf-8'))


def config():
    return read(HERE / 'orthopedic_updates.json')


def atomic_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(mode='w', dir=path.parent, encoding='utf-8', delete=False) as stream:
        temporary = Path(stream.name)
        try:
            json.dump(value, stream, ensure_ascii=False, indent=2)
            stream.write('\n')
            stream.close()
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)


def local_file(root, reference):
    base = (root.parent if reference.startswith('docs/') else root).resolve()
    path = (base / reference).resolve()
    if not path.is_relative_to(base) or not path.is_file():
        raise ValueError(f'找不到归档原件：{reference}')
    return path


def edition_format(url, label=''):
    kind = advertised_format(url, label)
    if kind in ARCHIVE_FORMATS:
        return kind
    # The Tianjin public notice CMS appends a literal n to some attachment names.
    match = re.search(r'(\.docx|\.xlsx|\.xls|\.pdf)n$', urlsplit(url).path, re.IGNORECASE)
    return match[1].lower() if match else None


def attachment_url(base, href):
    parts = urlsplit(urldefrag(urljoin(base, href.strip())).url)
    path = quote(parts.path, safe="/:%@!$&'()*+,;=")
    query = quote(parts.query, safe="/:%@!$&'()*+,;=?")
    return parts._replace(path=path, query=query).geturl()


def record_progress(root, task, spec):
    directory = root / ARCHIVE / task
    details = read(directory / 'last.json', {})
    verified = read(directory / 'verified.json', {})
    artifacts = read(directory / 'attachments.json', {})
    return dict(
        gap=verified['note'] if verified.get('status') == 'complete' else spec['missing'],
        sources=[dict(label=label, evidence=path) for label, path in spec['evidence']],
        last=details,
        verification=verified,
        log=str(ARCHIVE / task / 'last.json') if details else None,
        verified_log=str(ARCHIVE / task / 'verified.json') if verified else None,
        attachments=list(artifacts.values()),
    )


def register_verified(root, task, receipt, permitted):
    payload = read(receipt)
    if payload.get('id') != task or payload.get('status') not in {'complete', 'partial', 'archived'}:
        raise ValueError('核验记录须使用同一项目 ID 和有效核验状态。')
    if not payload.get('unit') or not payload.get('note') or not payload.get('evidence') or not payload.get('files'):
        raise ValueError('核验记录须包含统计口径、说明、详细核验记录和官方原件。')
    local_file(root, payload['evidence'])
    for key in ('official','collected'):
        value = payload[key]
        if (key == 'collected' or value is not None) and (type(value) is not int or value < 0):
            raise ValueError(f'无效报数: {key}')
    if payload['status'] == 'complete' and (payload['official'] != payload['collected'] or not payload['collected']):
        raise ValueError('已收齐要求同版、同口径的非零官方和本地报数。')
    for file in payload['files']:
        if not permitted(file['url']):
            raise ValueError('核验原件链接未登记，须先确认发布方。')
        path = local_file(root, file['file'])
        kind = edition_format(file['url'], path.name)
        if not kind or not re.fullmatch(r'[a-f0-9]{64}', file['sha256']):
            raise ValueError('核验原件须有可验证的格式与 SHA-256。')
        verify_format(path, kind)
        if digest_file(path)[0] != file['sha256']:
            raise ValueError(f'原件 SHA-256 不一致：{path.name}')
    atomic_json(root / ARCHIVE / task / 'verified.json', payload)


def collect(root, task, spec):
    base = root / ARCHIVE
    directory = base / task
    all_tasks = config()
    urls = list(spec['notices'])
    scan = spec.get('watch')
    scope = urls + ([scan[0]] if scan else [])
    # Any explicitly listed official partner can publish the same round's file.
    allowed = list(dict.fromkeys(scope + spec.get('allowed', [])))
    if not allowed:
        raise ValueError(f'{task} 没有登记官方来源')
    raw = SourceArchive({'id': task, 'urls': allowed}, base, 1024**3, 1)
    index_path = base / 'download-index.json'
    index = read(index_path, {})
    attachments_path = directory / 'attachments.json'
    attachments = read(attachments_path, {})
    baseline = {key: path for project in all_tasks.values()
                for key, path in project.get('known_attachments', {}).items()}
    report = dict(id=task, started_at=datetime.now(ZoneInfo('Asia/Shanghai')).isoformat(timespec='seconds'),
                  checked=[], new_files=0, reused_files=0, errors=[], gap=spec['missing'])
    seen = set()
    stopped_origins = set()
    inaccessible = False

    def event(url, state, **info):
        report['checked'].append(dict(url=url, state=state, **info))
        print(f'{state} {url}', flush=True)

    def fetch(url, kind=None, parent=None, label=''):
        nonlocal inaccessible
        if not raw.allowed(url) or origin(url) in stopped_origins:
            return None
        try:
            item, links = raw.save(url, expected=kind, parent=parent, label=label)
            item['file'] = str(ARCHIVE / item['file'])
            return item, links
        except (OSError, ValueError, RuntimeError, BadZipFile, subprocess.SubprocessError) as error:
            message = str(error)
            restricted = isinstance(error, HTTPError) and error.code in (401, 403, 429)
            restricted = restricted or 'Controlled or unavailable' in message
            if isinstance(error, HTTPError):
                error.close()
            if restricted:
                inaccessible = True
                stopped_origins.add(origin(url))
            report['errors'].append(dict(url=url, error=message, restricted=restricted))
            event(url, 'access-blocked' if restricted else 'error', reason=message)
            return None

    def save_attachment(url, kind, parent, label):
        if url in seen:
            return
        seen.add(url)
        previous = index.get(url)
        if previous and (root / previous['file']).is_file() and (root / previous['file']).stat().st_size == previous['bytes']:
            item = previous
            report['reused_files'] += 1
            event(url, 'reused', title=label, sha256=item['sha256'])
        elif url in baseline and (root / baseline[url]).is_file():
            path = local_file(root, baseline[url])
            item = dict(url=url, file=baseline[url], sha256=digest_file(path)[0],
                        bytes=path.stat().st_size, parent=parent, label=label, existing=True)
            report['reused_files'] += 1
            event(url, 'reused', title=label, sha256=item['sha256'])
        elif (saved := fetch(url, kind, parent, label)):
            item, _ = saved
            # The same byte content is stored once globally even if URLs differ.
            by_hash = next((old for old in index.values() if old['sha256'] == item['sha256']), None)
            if by_hash:
                if (root / by_hash['file']).is_file() and by_hash['file'] != item['file']:
                    (root / item['file']).unlink(missing_ok=True)
                    item['file'] = by_hash['file']
                report['reused_files'] += 1
                event(url, 'same-content', title=label, sha256=item['sha256'])
            else:
                report['new_files'] += 1
                event(url, 'added', title=label, sha256=item['sha256'])
        else:
            return
        index[url] = item
        atomic_json(index_path, index)
        added = next((old for old in attachments.values() if old['sha256'] == item['sha256']), None)
        if added:
            return
        attachments[url] = dict(item, label=label or item['label'])
        atomic_json(attachments_path, attachments)

    if scan and (saved := fetch(scan[0])):
        page, links = saved
        matching = {}
        for href, title in links:
            url = urljoin(scan[0], href)
            exact = re.fullmatch(r'/public/show([0-9]+)\.html', urlsplit(url).path)
            if exact and int(exact[1]) >= scan[2] and re.search(scan[1], title) and raw.allowed(url):
                matching[url] = title
        urls.extend(matching)
        event(scan[0], 'checked-list', matched=matching, evidence=page['file'], sha256=page['sha256'])

    for url in dict.fromkeys(urls):
        saved = fetch(url)
        if not saved:
            continue
        page, links = saved
        count = 0
        for href, label in links:
            child = attachment_url(page.get('final_url', url), href)
            if urlsplit(child).scheme in ('http','https') and raw.allowed(child) and (kind := edition_format(child, label)):
                if not label:
                    event(child, 'ignored-empty-anchor', parent=url)
                    continue
                save_attachment(child, kind, url, label)
                count += 1
        event(url, 'checked-notice', title=page['integrity'].get('title') or spec['title'], attachments=count,
              evidence=page['file'], sha256=page['sha256'])

    if report['new_files']:
        state = 'added'
    elif report['errors']:
        state = 'blocked' if inaccessible else 'partial'
    elif spec.get('portal') and not attachments:
        state = 'portal'
    else:
        state = 'no_change'
    now = datetime.now(ZoneInfo('Asia/Shanghai'))
    report.update(state=state, headline=LABELS[state], finished_at=now.isoformat(timespec='seconds'))
    filename = f'{now:%Y%m%d-%H%M%S}-{secrets.token_hex(3)}.json'
    atomic_json(directory / 'runs' / filename, report)
    atomic_json(directory / 'last.json', report)
    print(f"{LABELS[state]} · 新附件 {report['new_files']} · 复用 {report['reused_files']} · "
          f"异常 {len(report['errors'])} · 日志 {directory / 'runs' / filename}", flush=True)
    return state


def main():
    parser = ArgumentParser(description=__doc__)
    choices = config()
    parser.add_argument('--target', required=True, choices=choices)
    parser.add_argument('--data-root', type=Path)
    parser.add_argument('--receipt', type=Path, help='载入已经完成内容对账的结构化核验记录')
    args = parser.parse_args()
    from build_progress import DEFAULT_ROOT, render
    root = (args.data_root or DEFAULT_ROOT).resolve()
    spec = choices[args.target]
    base = root / ARCHIVE
    base.mkdir(parents=True, exist_ok=True)
    with (base / '.collector.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if args.receipt:
            official = {origin(url) for url in spec['notices'] + spec.get('allowed', [])}
            if spec.get('watch'):
                official.add(origin(spec['watch'][0]))
            register_verified(root, args.target, args.receipt, lambda url: origin(url) in official)
            status = 'verified'
            print(LABELS[status], flush=True)
        else:
            status = collect(root, args.target, spec)
    render(root)
    return int(status in {'partial', 'blocked'})


if __name__ == '__main__':
    raise SystemExit(main())
