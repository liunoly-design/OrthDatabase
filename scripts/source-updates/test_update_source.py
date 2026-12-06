"""Exercise archive integrity and HTTP handling using a local fixture only."""

from hashlib import md5
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import json
import unittest
from zipfile import ZipFile

from update_source import SourceArchive, check_archive


class Fixtures(BaseHTTPRequestHandler):
    sheet = b''
    requested = []
    base = ''

    def log_message(self, fmt, *args):
        pass

    def do_GET(self):
        self.requested.append(self.path)
        if self.path == '/limited':
            self.send_error(429)
            return
        if self.path == '/redirect':
            self.send_response(302)
            self.send_header('Location', 'http://127.0.0.1:1/elsewhere')
            self.end_headers()
            return
        body = {
            '/list': b'<title>Public notices</title><a href="/notice/1">Official notice</a>',
            '/notice/1': b'<title>Official notice</title><a href="/price.xlsx">price.xlsx</a>',
            '/price.xlsx': self.sheet,
            '/invalid.xlsx': b'<title>Please sign in</title>',
        }.get(self.path)
        if body is None:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class ArchiveTests(unittest.TestCase):
    def setUp(self):
        zipped = BytesIO()
        with ZipFile(zipped, 'w') as file:
            file.writestr('xl/workbook.xml', '<?xml version="1.0"?><workbook/>')
        Fixtures.sheet = zipped.getvalue()
        Fixtures.requested = []
        self.server = ThreadingHTTPServer(('127.0.0.1', 0), Fixtures)
        self.thread = Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base = f'http://127.0.0.1:{self.server.server_port}'
        self.directory = TemporaryDirectory()
        self.target = Path(self.directory.name)
        self.source = {'id': 'fixture', 'urls': [self.base + '/list'], 'notice_regex': r'/notice/\d+$'}
        self.worker = SourceArchive(self.source, self.target, 1024**2, 0)

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()
        self.directory.cleanup()

    def report(self):
        return json.loads(sorted((self.target / 'runs').glob('*.json'))[-1].read_text())

    def test_notice_attachment_replay_and_local_check(self):
        for _ in range(2):
            self.assertTrue(self.worker.collect(self.source['urls'], 5, 5, True))
        report = self.report()
        self.assertEqual(len(report['saved']), 3)
        self.assertEqual(len(list((self.target / 'files').iterdir())), 3)
        attachment = report['saved'][-1]
        self.assertEqual(attachment['parent'], self.base + '/notice/1')
        self.assertEqual(attachment['integrity']['method'], 'zip-crc')
        self.assertEqual(attachment['md5'], md5(Fixtures.sheet, usedforsecurity=False).hexdigest())
        self.assertEqual(check_archive(self.target), 0)
        (self.target / attachment['file']).write_bytes(b'stale')
        with self.assertRaises(ValueError):
            check_archive(self.target)

    def test_limits_and_redirects_do_not_fetch_later_pages(self):
        for path in ('/limited', '/redirect'):
            self.assertFalse(self.worker.collect([self.base + path, self.base + '/list'], 5, 5, True))
            self.assertEqual(self.report()['status'], 'access-stopped')
        self.assertEqual(Fixtures.requested, ['/limited', '/redirect'])

    def test_rejects_bad_format_and_mismatched_official_md5(self):
        self.assertFalse(self.worker.collect([self.base + '/invalid.xlsx'], 0, 0, False))
        self.assertFalse(self.worker.collect([self.base + '/price.xlsx'], 0, 0, False, expected_md5='0' * 32))
        self.assertFalse((self.target / 'files').exists())
        self.assertIn('MD5', self.report()['errors'][0]['error'])


if __name__ == '__main__':
    unittest.main()
