"""Serve the collection dashboard and run registered updates on this computer."""

from argparse import ArgumentParser
from datetime import datetime
import fcntl
from hashlib import sha256
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from mimetypes import guess_type
import os
from pathlib import Path
import re
import secrets
import shlex
import sqlite3
from shutil import copyfileobj
import subprocess
import sys
from threading import Lock, Thread
from urllib.parse import parse_qs, quote, urlsplit
from zoneinfo import ZoneInfo

from build_progress import DEFAULT_ROOT, compose_page, load_dashboard, render
from progress_matrix import LOCAL_PORT, command_arguments
from province_price_progress import CATALOGUE_CODES, code_records, listed_codes


def current_time():
    return datetime.now(ZoneInfo('Asia/Shanghai')).isoformat(timespec='seconds')


class Dashboard:
    def __init__(self, root):
        self.root = root
        self.index = render(root)
        self.runs_dir = self.index.parent / '更新记录'
        self.runs_dir.mkdir(exist_ok=True)
        self.token = secrets.token_urlsafe(32)
        self.mutex = Lock()
        self.records = {}
        self.active = None
        self.snapshot = None
        self.price_lookups = {}
        for path in sorted(self.runs_dir.glob('*.json'), key=lambda file: file.stat().st_mtime_ns):
            item = json.loads(path.read_text(encoding='utf-8'))
            if item['state'] == 'running':
                item.update(state='interrupted', finished_at=current_time())
                self.save(item)
            self.records[item['target']] = item

    def page(self):
        with self.mutex:
            version = self.index.stat().st_mtime_ns
            if self.snapshot and self.snapshot[0] == version:
                return self.snapshot
            model = load_dashboard(self.root)
            files = {}

            def evidence_link(path):
                key = sha256(os.fsencode(path)).hexdigest()[:24]
                files[key] = path
                return f'/evidence/{key}'

            body = compose_page(*model, href=evidence_link, token=self.token)
            updated = datetime.fromtimestamp(self.index.stat().st_mtime, ZoneInfo('Asia/Shanghai')).isoformat(timespec='seconds')
            body = body.replace('PROGRESS_TIMESTAMP', updated).replace('PROGRESS_REVISION', str(version))
            self.price_lookups = model[-1]['province_price']['lookups']
            self.snapshot = (version, body.encode(), files, model[-1]['actions'])
            return self.snapshot

    def save(self, record):
        path = self.runs_dir / (record['id'] + '.json')
        temporary = path.with_suffix('.tmp')
        temporary.write_text(json.dumps(record, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        temporary.replace(path)

    def start(self, target):
        _, _, _, actions = self.page()
        action = actions.get(target)
        if action is None:
            return HTTPStatus.NOT_FOUND, {'error': '没有登记这个项目的更新程序。'}
        script = (self.root / action['program']).resolve()
        launchers = (self.root / '更新程序/sources').resolve()
        if script.parent != launchers or not script.is_file():
            return HTTPStatus.NOT_FOUND, {'error': '本地更新程序不存在，请重新生成来源清单。'}
        with self.mutex:
            if self.active:
                return HTTPStatus.CONFLICT, {'error': '有一个更新正在执行。完成后可以运行其他项目。'}
            args = command_arguments(action)
            record = dict(id=secrets.token_hex(12), target=target, state='running',
                          started_at=current_time(), command=shlex.join([action['program'], *args]))
            self.save(record)
            self.records[target] = record
            self.active = target
            Thread(target=self.run, args=(record, script, args)).start()
        return HTTPStatus.ACCEPTED, record

    def run(self, record, script, args):
        code = 1
        updated = False
        log = self.runs_dir / (record['id'] + '.log')
        try:
            with log.open('wb', buffering=0) as output:
                before = self.index.stat().st_mtime_ns
                try:
                    child = subprocess.run(
                        [sys.executable, '-u', str(script), *args], cwd=self.root.parent,
                        stdin=subprocess.DEVNULL, stdout=output, stderr=subprocess.STDOUT,
                        env={**os.environ, 'PYTHONDONTWRITEBYTECODE': '1'},
                    )
                    code = child.returncode
                    render(self.root)
                    updated = self.index.stat().st_mtime_ns != before
                except (OSError, ValueError, KeyError) as error:
                    output.write(f'更新处理失败：{error}\n'.encode())
                    code = code or 1
        finally:
            with self.mutex:
                state = 'finished' if code == 0 else 'failed'
                record = dict(record, state=state, exit_code=code, finished_at=current_time(), data_changed=updated)
                try:
                    self.save(record)
                    self.records[record['target']] = record
                finally:
                    self.active = None

    def statuses(self):
        with self.mutex:
            records = {key: dict(value) for key, value in self.records.items()}
            return {'active': self.active, 'runs': records, 'revision': str(self.index.stat().st_mtime_ns)}

    def log_tail(self, target):
        with self.mutex:
            record = self.records.get(target)
        if not record:
            return None
        path = self.runs_dir / (record['id'] + '.log')
        if not path.is_file():
            return ''
        with path.open('rb') as log:
            log.seek(max(0, path.stat().st_size - 12_000))
            return log.read().decode('utf-8', errors='replace')

    def price_code(self, source, code, prefix, after):
        self.page()
        definition = self.price_lookups.get(source)
        if definition is None:
            return HTTPStatus.NOT_FOUND, {'error': '该来源尚未接入编码检索。'}
        if code and not CATALOGUE_CODES.fullmatch(code):
            return HTTPStatus.BAD_REQUEST, {'error': '请输入完整的 15、20 或 27 位医保耗材编码。'}
        if not code and (not re.fullmatch(r'C[0-9]{2}', prefix) or
                         (after and not (CATALOGUE_CODES.fullmatch(after) and after.startswith(prefix)))):
            return HTTPStatus.BAD_REQUEST, {'error': '请选择有效的医保耗材分类。'}
        try:
            result = code_records(self.root, definition, code) if code else listed_codes(self.root, definition, prefix, after)
        except (OSError, ValueError, sqlite3.Error) as error:
            print(f'读取价格原表失败: {error}', file=sys.stderr)
            return HTTPStatus.SERVICE_UNAVAILABLE, {'error': '本地价格档案暂时无法读取，请刷新后重试。'}
        return HTTPStatus.OK, {'records' if code else 'codes': result[:20], 'more': len(result) > 20}


class Handler(BaseHTTPRequestHandler):
    def send_bytes(self, status, body, content_type='application/json; charset=utf-8'):
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.end_headers()
        self.wfile.write(body)

    def send_json(self, status, value):
        self.send_bytes(status, json.dumps(value, ensure_ascii=False).encode())

    def valid_host(self):
        return self.headers.get('Host') == self.server.host

    def do_GET(self):
        if not self.valid_host():
            self.send_error(HTTPStatus.FORBIDDEN)
            return
        dashboard = self.server.dashboard
        parsed = urlsplit(self.path)
        try:
            if parsed.path == '/':
                _, page, _, _ = dashboard.page()
                self.send_bytes(HTTPStatus.OK, page, 'text/html; charset=utf-8')
            elif parsed.path == '/api/runs':
                self.send_json(HTTPStatus.OK, dashboard.statuses())
            elif parsed.path == '/api/log':
                target = parse_qs(parsed.query).get('target', [''])[0]
                log = dashboard.log_tail(target)
                if log is None:
                    self.send_json(HTTPStatus.NOT_FOUND, {'error': '此项目暂无运行记录。'})
                else:
                    self.send_json(HTTPStatus.OK, {'log': log})
            elif parsed.path == '/api/price-code':
                query = parse_qs(parsed.query)
                status, result = dashboard.price_code(*(query.get(key, [''])[0] for key in ('source','code','prefix','after')))
                self.send_json(status, result)
            elif parsed.path.startswith('/evidence/'):
                _, _, files, _ = dashboard.page()
                path = files.get(parsed.path.removeprefix('/evidence/'))
                if not path or not path.is_file():
                    self.send_error(HTTPStatus.NOT_FOUND)
                    return
                self.send_response(HTTPStatus.OK)
                file_type = 'text/plain; charset=utf-8'
                if path.suffix.lower() in {
                    '.pdf', '.xls', '.xlsx', '.doc', '.docx', '.zip', '.rar', '.7z', '.sqlite3', '.png', '.csv',
                }:
                    file_type = guess_type(path)[0] or 'application/octet-stream'
                    self.send_header('Content-Disposition', f"attachment; filename*=UTF-8''{quote(path.name)}")
                self.send_header('Content-Type', file_type)
                self.send_header('Content-Length', str(path.stat().st_size))
                self.send_header('X-Content-Type-Options', 'nosniff')
                self.end_headers()
                with path.open('rb') as source:
                    copyfileobj(source, self.wfile)
            else:
                self.send_error(HTTPStatus.NOT_FOUND)
        except (OSError, ValueError) as error:
            self.log_error('Dashboard GET error: %s', error)

    def do_POST(self):
        dashboard = self.server.dashboard
        allowed_origin = f'http://{self.server.host}'
        if (not self.valid_host() or self.headers.get('Origin') != allowed_origin
                or self.headers.get('X-Progress-Token') != dashboard.token):
            self.send_json(HTTPStatus.FORBIDDEN, {'error': '请在本地看板页面内运行更新。'})
            return
        if self.path != '/api/update':
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        try:
            length = int(self.headers.get('Content-Length', '0'))
            if not 0 < length <= 2048:
                raise ValueError('unexpected length')
            payload = json.loads(self.rfile.read(length))
            if not isinstance(payload, dict) or not isinstance(payload.get('target'), str):
                raise ValueError('invalid target')
        except (ValueError, UnicodeDecodeError):
            self.send_json(HTTPStatus.BAD_REQUEST, {'error': '无法读取更新项目。'})
            return
        status, value = dashboard.start(payload['target'])
        self.send_json(status, value)


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('--data-root', type=Path, default=DEFAULT_ROOT)
    parser.add_argument('--port', default=LOCAL_PORT, type=int)
    args = parser.parse_args()
    root = args.data_root.resolve()
    directory = root / '进度看板'
    directory.mkdir(exist_ok=True)
    with (directory / '.server.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            parser.exit(1, '这份归档已经有一个本地更新服务。\n')
        with ThreadingHTTPServer(('127.0.0.1', args.port), Handler) as http:
            http.host = f'127.0.0.1:{http.server_port}'
            http.dashboard = Dashboard(root)
            print(f'采集进度看板 http://{http.host}/', flush=True)
            try:
                http.serve_forever()
            except KeyboardInterrupt:
                pass


if __name__ == '__main__':
    main()
