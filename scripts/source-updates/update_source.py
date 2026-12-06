"""Archive public source responses and their supporting evidence by content hash."""

import argparse
from datetime import datetime
from hashlib import md5, sha256
from html.parser import HTMLParser
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from time import monotonic, sleep
from urllib.error import HTTPError
from urllib.parse import unquote, urldefrag, urljoin, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from zipfile import BadZipFile, ZipFile


HERE = Path(__file__).resolve().parent
FORMATS = ('.xlsx', '.xls', '.csv', '.tsv', '.pdf', '.zip', '.docx', '.doc', '.rar', '.7z', '.json', '.xml')
OPEN_XML = {'.xlsx': 'xl/workbook.xml', '.docx': 'word/document.xml'}
OLE = bytes.fromhex('d0cf11e0a1b11ae1')
MAX_EXPANDED = 24 * 1024**3


def digest_file(path):
    strong = sha256()
    original = md5(usedforsecurity=False)
    with path.open('rb') as stream:
        for block in iter(lambda: stream.read(1024**2), b''):
            strong.update(block)
            original.update(block)
    return strong.hexdigest(), original.hexdigest()


def portable_url(value):
    parts = urlsplit(value)
    if parts.scheme not in ('http', 'https') or not parts.hostname or parts.username or parts.password:
        raise ValueError(f'Invalid source URL: {value}')
    return parts


def origin(value):
    parts = portable_url(value)
    default_port = 443 if parts.scheme == 'https' else 80
    return parts.hostname, parts.port or default_port


def end_format(name):
    name = unquote(name).strip().lower()
    return next((suffix for suffix in FORMATS if name.endswith(suffix)), None)


def advertised_format(url, label=''):
    parts = urlsplit(url)
    # Use filename-like text only. An arbitrary web page ending in .html is a document.
    for match in (parts.path, *re.split(r'[&=]', parts.query), label):
        suffix = end_format(match)
        if suffix:
            return suffix
    return None


class Links(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.links = []
        self.current = None
        self.title_parts = []
        self.in_title = False

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == 'a' and attrs.get('href'):
            self.current = (attrs['href'], [attrs.get('download') or attrs.get('title') or ''])
        if tag == 'title':
            self.in_title = True

    def handle_data(self, data):
        if self.current:
            self.current[1].append(data)
        if self.in_title:
            self.title_parts.append(data)

    def handle_endtag(self, tag):
        if tag == 'a' and self.current:
            url, labels = self.current
            self.links.append((url, ' '.join(filter(None, map(str.strip, labels)))))
            self.current = None
        if tag == 'title':
            self.in_title = False


def html_links(path, charset=None):
    raw = path.read_bytes()
    encodings = [charset, 'utf-8-sig', 'gb18030']
    for encoding in filter(None, encodings):
        try:
            text = raw.decode(encoding)
            break
        except (UnicodeError, LookupError):
            continue
    else:
        raise ValueError('Unable to decode public page')
    parser = Links()
    parser.feed(text)
    title = ''.join(parser.title_parts).strip()
    if re.fullmatch(r'.*(?:验证码|访问受限|访问被拒绝|统一身份认证|用户登录|安全验证|Access Denied|Forbidden|Just a moment).*',
                    title, re.IGNORECASE):
        raise ValueError(f'Controlled or unavailable page: {title}')
    return title, parser.links


def verify_format(path, suffix):
    with path.open('rb') as stream:
        magic = stream.read(16)
    if suffix in {*OPEN_XML, '.zip'}:
        with ZipFile(path) as archive:
            entries = archive.infolist()
            if not entries or sum(item.file_size for item in entries) > MAX_EXPANDED:
                raise ValueError('Empty archive or exceeds expanded-size safety limit')
            if suffix in OPEN_XML and OPEN_XML[suffix] not in archive.namelist():
                raise ValueError(f'Missing format member {OPEN_XML[suffix]}')
            bad_member = archive.testzip()
            if bad_member:
                raise ValueError(f'ZIP CRC failed: {bad_member}')
            return {'method': 'zip-crc', 'archive_entries': len(entries)}
    signatures = {'.pdf': b'%PDF-', '.xls': OLE, '.doc': OLE, '.rar': b'Rar!\x1a\x07',
                  '.7z': b"7z\xbc\xaf\x27\x1c"}
    if suffix in signatures:
        if not magic.startswith(signatures[suffix]):
            raise ValueError(f'Response does not match {suffix}')
        if suffix == '.pdf' and shutil.which('pdfinfo'):
            result = subprocess.run(['pdfinfo', str(path)], capture_output=True, text=True, timeout=60)
            pages = re.search(r'^Pages:\s*([1-9][0-9]*)', result.stdout, re.MULTILINE)
            if result.returncode or not pages:
                raise ValueError('PDF page tree could not be read')
            return {'method': 'pdfinfo', 'pages': int(pages[1])}
        return {'method': 'file-signature'}
    if suffix == '.json':
        with path.open('rb') as stream:
            data = json.load(stream)
        return {'method': 'json-syntax', 'root_type': type(data).__name__}
    if suffix in ('.csv', '.tsv', '.xml'):
        with path.open('rb') as stream:
            sample = stream.read(65536)
        if re.search(rb'<(?:!doctype\s+html|html|head|body)(?:\s|>)', sample, re.IGNORECASE):
            raise ValueError('HTML returned instead of the advertised document')
        if suffix == '.xml' and not sample.lstrip(b'\xef\xbb\xbf \t\r\n').startswith(b'<'):
            raise ValueError('Expected XML content')
        if not sample:
            raise ValueError('Empty text document')
        return {'method': 'text-format-check'}
    raise ValueError(f'Unsupported attachment format: {suffix}')


class Redirects(HTTPRedirectHandler):
    def __init__(self, permitted):
        self.permitted = permitted

    def redirect_request(self, request, response, code, message, headers, new_url):
        if origin(new_url) not in self.permitted:
            raise ValueError(f'Redirect outside source allowlist: {new_url}')
        if urlsplit(request.full_url).scheme == 'https' and urlsplit(new_url).scheme != 'https':
            raise ValueError(f'HTTPS downgrade: {new_url}')
        return super().redirect_request(request, response, code, message, headers, new_url)


class SourceArchive:
    def __init__(self, source, target, max_bytes, delay):
        self.source = source
        self.target = target
        self.max_bytes = max_bytes
        self.delay = delay
        urls = [*source['urls'], *source.get('allowed_urls', [])]
        self.permitted = {origin(url) for url in urls}
        self.permitted.update((urlsplit(url).hostname, 443) for url in urls
                              if urlsplit(url).scheme == 'http' and urlsplit(url).port in (None, 80))
        self.transport = build_opener(Redirects(self.permitted))
        self.last_request = None

    def allowed(self, url):
        return origin(url) in self.permitted

    def write_blob(self, staging, suffix):
        strong, original = digest_file(staging)
        target = self.target / 'files' / f'{strong}{suffix}'
        target.parent.mkdir(parents=True, exist_ok=True)
        # Content-addressed: older bytes and names referenced in notices remain available.
        if target.exists() and digest_file(target)[0] != strong:
            raise ValueError(f'Local archive hash no longer matches: {target}')
        if not target.exists():
            os.replace(staging, target)
        return {'file': str(target.relative_to(self.target)), 'sha256': strong,
                'md5': original, 'bytes': target.stat().st_size}

    def save(self, url, expected=None, parent=None, label='', provided=None, official_md5=None):
        if not self.allowed(url):
            raise ValueError(f'Not an origin registered for {self.source["id"]}: {url}')
        suffix = expected or advertised_format(url, label)
        scratch = self.target / 'staging'
        scratch.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=scratch, delete=False) as staged:
            stage = Path(staged.name)
            try:
                response_metadata = {}
                charset = None
                if provided:
                    if provided.stat().st_size > self.max_bytes:
                        raise ValueError('Manual file exceeds configured transfer limit')
                    with provided.open('rb') as stream:
                        shutil.copyfileobj(stream, staged, length=1024**2)
                    response_metadata['manual_file'] = provided.name
                else:
                    if self.last_request is not None:
                        sleep(max(0, self.delay - (monotonic() - self.last_request)))
                    request = Request(urldefrag(url).url, headers={'User-Agent': 'OrthopedicArchive/1.0'})
                    self.last_request = monotonic()
                    with self.transport.open(request, timeout=45) as response:
                        if response.status != 200:
                            raise ValueError(f'Expected full response, HTTP {response.status}')
                        raw_length = response.headers.get('Content-Length')
                        length = int(raw_length) if raw_length is not None else None
                        if length is not None and length > self.max_bytes:
                            raise ValueError('Server response exceeds configured transfer limit')
                        disposition = response.headers.get_filename()
                        suffix = suffix or advertised_format(response.geturl(), disposition or '')
                        charset = response.headers.get_content_charset()
                        size = 0
                        for block in iter(lambda: response.read(1024**2), b''):
                            size += len(block)
                            if size > self.max_bytes:
                                raise ValueError('Server response exceeds configured transfer limit')
                            staged.write(block)
                        if length is not None and size != length:
                            raise ValueError(f'Incomplete response: {size} bytes, expected {length}')
                        response_metadata = dict(final_url=response.geturl(), content_type=response.headers.get_content_type(),
                                                 last_modified=response.headers.get('Last-Modified'),
                                                 etag=response.headers.get('ETag'), server_date=response.headers.get('Date'),
                                                 filename=disposition)
                staged.flush()
                if stage.stat().st_size == 0:
                    raise ValueError('Empty response')
                if suffix:
                    integrity = verify_format(stage, suffix)
                    document_links = []
                else:
                    title, document_links = html_links(stage, charset)
                    if not title and not document_links:
                        raise ValueError('Response has no recognizable public HTML title or links')
                    suffix = '.html'
                    integrity = {'method': 'html', 'title': title}
                if official_md5 and digest_file(stage)[1] != official_md5:
                    raise ValueError('Official MD5 and actual attachment MD5 differ')
                stored = self.write_blob(stage, suffix)
                result = dict(url=url, parent=parent, label=label, integrity=integrity,
                              official_md5=official_md5, **stored, **response_metadata)
                return result, document_links
            finally:
                stage.unlink(missing_ok=True)

    def collect(self, seeds, notice_limit, attachment_limit, follow, provided=None, expected_md5=None):
        notices, attachments = {}, {}
        seen = set()
        results, errors = [], []

        def save_one(url, suffix=None, parent=None, label='', local=None, official_md5=None):
            if url in seen:
                return
            seen.add(url)
            try:
                item, links = self.save(url, suffix, parent, label, local, official_md5)
                results.append(item)
                base = item.get('final_url', url)
                for href, title in links:
                    linked = urljoin(base, href.strip())
                    if href.startswith('#') or urlsplit(linked).scheme not in ('http', 'https'):
                        continue
                    try:
                        allowed = self.allowed(linked)
                    except ValueError:
                        continue
                    if not allowed:
                        continue
                    linked = urldefrag(linked).url
                    if linked in seen:
                        continue
                    kind = advertised_format(linked, title)
                    if kind:
                        attachments.setdefault(linked, (kind, url, title))
                    elif notice_match and title and re.search(notice_match, linked):
                        notices.setdefault(linked, (None, url, title))
            except (OSError, ValueError, RuntimeError, BadZipFile, subprocess.SubprocessError) as error:
                errors.append({'url': url, 'parent': parent, 'error': str(error)})
                if isinstance(error, HTTPError):
                    error.close()
                    if error.code in (401, 403, 429):
                        return 'stopped'
                if re.search(r'Controlled or unavailable page|Redirect outside source allowlist', str(error)):
                    return 'stopped'

        notice_match = self.source.get('notice_regex') if follow else None
        stopped = False
        try:
            for url in seeds:
                if save_one(url, end_format(provided.name) if provided else None,
                            local=provided, official_md5=expected_md5):
                    stopped = True
                    return False
            for url, info in list(notices.items())[:notice_limit]:
                if save_one(url, *info):
                    stopped = True
                    return False
            if follow:
                for url, info in list(attachments.items())[:attachment_limit]:
                    if save_one(url, *info):
                        stopped = True
                        return False
            return not errors
        finally:
            status = 'access-stopped' if stopped else 'partial' if errors else 'saved'
            now = datetime.now().astimezone()
            report = dict(source=self.source['id'], checked_at=now.isoformat(), status=status,
                          seeds=seeds, notices_discovered=len(notices), attachments_discovered=len(attachments),
                          attachment_following=follow, saved=results, errors=errors)
            runs = self.target / 'runs'
            runs.mkdir(parents=True, exist_ok=True)
            name = now.strftime('%Y-%m-%dT%H-%M-%S.%f%z')
            temp = runs / f'{name}.tmp'
            temp.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
            final = temp.with_suffix('.json')
            temp.replace(final)
            print(f'{status}: {len(results)} files, {len(errors)} errors; {final}', flush=True)


def read_sources():
    return json.loads((HERE / 'sources.json').read_text(encoding='utf-8'))


def run_native(source, data_root, command):
    name, *additional = command
    selected = next((value for value in source.get('native', []) if value['name'] == name), None)
    if selected is None:
        raise ValueError(f'Unknown existing collector or verifier for this source: {name}')
    program = data_root / selected['script']
    if not program.is_file():
        raise ValueError(f'Existing collector missing: {program}')
    return subprocess.call([sys.executable, '-u', str(program), *selected.get('args', []), *additional],
                           cwd=data_root.parent)


def check_archive(target):
    runs = sorted((target / 'runs').glob('*.json'))
    if not runs:
        raise ValueError('No runs archived for this source')
    files = {}
    for manifest in runs:
        run = json.loads(manifest.read_text(encoding='utf-8'))
        for entry in run['saved']:
            expected = (entry['sha256'], entry['md5'], entry['bytes'])
            previous = files.setdefault(entry['file'], expected)
            if previous != expected:
                raise ValueError(f'Conflicting blob records in {manifest}: {entry["file"]}')
    for relative, (strong, original, size) in files.items():
        path = (target / relative).resolve()
        if not path.is_relative_to(target.resolve()) or path.stat().st_size != size:
            raise ValueError(f'Unexpected path or length: {relative}')
        if digest_file(path) != (strong, original):
            raise ValueError(f'Local archive checksum mismatch: {relative}')
    print(f'{len(runs)} runs, {len(files)} unique files checked; {target}')
    return 0


def refresh_progress(data_root):
    try:
        from build_progress import render
        print(f'采集进度看板: {render(data_root)}', flush=True)
    except (ImportError, OSError, ValueError, KeyError) as error:
        print(f'采集进度看板待刷新: {error}', file=sys.stderr)


def main(source_id, args=None):
    source = read_sources()[source_id]
    parser = argparse.ArgumentParser(description=source['label'])
    parser.add_argument('--plan', action='store_true', help='Show source, official URLs and existing collectors without network I/O')
    parser.add_argument('--check', action='store_true', help='Verify saved files against local run manifests, without network I/O')
    parser.add_argument('--url', action='append', help='Official page or attachment URL at a registered origin')
    parser.add_argument('--urls-file', type=Path, help='UTF-8 file of official URLs, one per line')
    parser.add_argument('--import-file', type=Path, help='Save one file obtained directly from its official publication')
    parser.add_argument('--md5', help='Verify the official MD5 of one explicit attachment URL or imported file')
    parser.add_argument('--no-follow', action='store_true', help='Save only the supplied page or attachment')
    parser.add_argument('--max-notices', type=int, default=20)
    parser.add_argument('--max-attachments', type=int, default=120)
    parser.add_argument('--max-bytes', type=int, default=2 * 1024**3)
    parser.add_argument('--delay', type=float, default=1.0, help='Seconds between requests to this source')
    parser.add_argument('--native', nargs=argparse.REMAINDER, metavar='PROGRAM', help='Invoke named existing collector with remaining arguments')
    opt = parser.parse_args(args)
    if opt.plan:
        print(json.dumps(source, ensure_ascii=False, indent=2))
        return 0
    data = HERE.parent
    target = HERE / '运行归档' / source_id
    try:
        if opt.check:
            return check_archive(target)
        if opt.native is not None:
            if not opt.native:
                raise ValueError('Use a named collector listed in --plan')
            status = run_native(source, data, opt.native)
            if status == 0:
                refresh_progress(data)
            return status
        urls = list(opt.url or [])
        if opt.urls_file:
            urls.extend(line.strip() for line in opt.urls_file.read_text(encoding='utf-8').splitlines()
                        if line.strip() and not line.lstrip().startswith('#'))
        if opt.import_file and (len(urls) != 1 or not end_format(opt.import_file.name)):
            raise ValueError('--import-file requires one official --url and a supported extension')
        if opt.import_file and (published_format := advertised_format(urls[0])):
            if published_format != end_format(opt.import_file.name):
                raise ValueError('Imported file extension differs from the official attachment URL')
        if opt.md5 and (len(urls) != 1 or not re.fullmatch(r'[a-fA-F0-9]{32}', opt.md5)):
            raise ValueError('--md5 requires one explicit official URL and a 32-digit checksum')
        if opt.max_notices < 0 or opt.max_attachments < 0 or opt.max_bytes < 1 or not opt.delay >= 1:
            raise ValueError('Use nonnegative limits, a positive byte limit and a delay of at least 1 second')
        if not urls:
            if source['mode'] in ('manual', 'specialized'):
                raise ValueError('Use --plan for the existing collector, public browser URL, or manually obtained attachment')
            urls = source['urls']
        snapshot = SourceArchive(source, target, opt.max_bytes, opt.delay)
        for url in urls:
            if not snapshot.allowed(url):
                raise ValueError(f'URL is outside this source: {url}')
        if not snapshot.collect(list(dict.fromkeys(urls)), opt.max_notices, opt.max_attachments,
                                not opt.no_follow and not opt.import_file, opt.import_file,
                                opt.md5.lower() if opt.md5 else None):
            return 1
    except (OSError, ValueError) as error:
        parser.exit(1, f'{error}\n')
    refresh_progress(data)
    return 0
