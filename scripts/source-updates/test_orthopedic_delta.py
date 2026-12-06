"""Regression checks for targeted incremental collection and receipt validation."""

from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from orthopedic_delta import ARCHIVE, atomic_json, attachment_url, collect, digest_file, read, register_verified


class IncrementalTests(TestCase):
    def test_attachment_urls_use_one_key_for_raw_and_escaped_chinese_names(self):
        base = 'https://example.org/notice/'
        encoded = 'https://example.org/notice/(file)%E9%99%84%E4%BB%B6.xlsx'
        self.assertEqual(attachment_url(base, '(file)附件.xlsx'), encoded)
        self.assertEqual(attachment_url(base, encoded), encoded)

    def test_related_attachments_only_and_replay_appends_a_log(self):
        base = 'https://example.org'
        listing = base + '/public/0-1.html'
        notice = base + '/public/show14569.html'
        sheet = base + '/new.csv'
        raw_path = ARCHIVE / 'files/price.csv'
        spec = dict(title='运动医学', missing='官方明细待核', notices=[],
                    watch=[listing, '运动医学.*增补', 14569])
        with TemporaryDirectory() as tmp, patch('orthopedic_delta.SourceArchive') as transport:
            root = Path(tmp)
            path = root / raw_path
            path.parent.mkdir(parents=True)
            path.write_text('医保编码,中选价\nC030,100\n', encoding='utf-8')
            digest, _ = digest_file(path)
            worker = transport.return_value
            worker.allowed.side_effect = lambda url: url.startswith(base)
            responses = {
                listing: (dict(file='index.html', sha256='index'), [
                    ('/public/show14569.html','运动医学增补'), ('/public/show14550.html','运动医学增补'),
                    ('/public/show14570.html','眼科增补'), ('javascript:void(0)','')]),
                notice: (dict(file='notice.html', sha256='notice', integrity={'title':'运动医学增补'}), [
                    ('/old.csv',''), ('/new.csv','附件')]),
                sheet: (dict(file='files/price.csv', sha256=digest, bytes=path.stat().st_size,
                             url=sheet,label='附件'), []),
            }
            worker.save.side_effect = lambda url, **kwargs: (dict(responses[url][0]), responses[url][1])
            self.assertEqual(collect(root,'sports',spec),'added')
            self.assertEqual(collect(root,'sports',spec),'no_change')
            calls = [call.args[0] for call in worker.save.call_args_list]
            self.assertEqual(calls, [listing,notice,sheet,listing,notice])
            reports = list((root / ARCHIVE / 'sports/runs').glob('*.json'))
            self.assertEqual(len(reports), 2)
            latest = read(root / ARCHIVE / 'sports/last.json')
            self.assertEqual((latest['new_files'],latest['reused_files']), (0,1))
            self.assertIn('ignored-empty-anchor', {item['state'] for item in latest['checked']})

    def test_receipt_does_not_promote_unverified_or_mismatched_counts(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / 'proof.csv').write_text('price\n100\n',encoding='utf-8')
            receipt = root / 'receipt.json'
            payload = dict(id='spine',status='complete',official=1,collected=1,unit='条中选价',
                           evidence='proof.csv',note='原表已核验',
                           files=[dict(url='https://example.org/proof.csv',file='proof.csv',sha256='0'*64)])
            verified = root / ARCHIVE / 'spine/verified.json'
            atomic_json(receipt,payload)
            with self.assertRaisesRegex(ValueError,'SHA-256'):
                register_verified(root,'spine',receipt,lambda url: True)
            payload['files'][0]['sha256'] = digest_file(root / 'proof.csv')[0]
            payload['official'] = 2
            atomic_json(receipt,payload)
            with self.assertRaisesRegex(ValueError,'已收齐'):
                register_verified(root,'spine',receipt,lambda url: True)
            self.assertFalse(verified.is_file())
            payload['official'] = 1
            atomic_json(receipt,payload)
            register_verified(root,'spine',receipt,lambda url: True)
            self.assertEqual(read(verified)['collected'],1)
