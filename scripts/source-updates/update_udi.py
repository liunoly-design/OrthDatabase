"""Fetch a selected official NMPA UDI ZIP and verify it before promotion."""

from argparse import ArgumentParser
from datetime import date
import json
from pathlib import Path
import re
import subprocess
import sys
from tempfile import NamedTemporaryFile
from urllib.parse import urlsplit


UDI = Path(__file__).resolve().parents[1] / 'udi'
PACKAGE_NAME = re.compile(r'UDID_(?:FULL_RELEASE|DAY_UPDATE|WEEKLY_UPDATE|MONTH_UPDATE)_\d{6,8}(?:_\d{8})?\.zip')


def check_registry(day):
    check = subprocess.run([sys.executable, '-u', str(UDI / 'check_official_daily_release.py'),
                            day.isoformat()], capture_output=True, text=True)
    print(check.stdout, end='', flush=True)
    print(check.stderr, end='', file=sys.stderr, flush=True)
    check.check_returncode()
    reports = [line.split()[0] for line in check.stdout.splitlines() if line.startswith('sources/rechecks/')]
    if len(reports) != 1:
        raise ValueError('Missing or ambiguous official publication audit')
    return UDI / reports[0]


def download(entry, digest_pair, requests):
    published = UDI / 'archives' / entry['name']
    pending = published.with_suffix('.zip.part')
    current = published if published.exists() else pending
    if current.exists():
        with current.open('rb') as stream:
            if digest_pair(stream)[0] == entry['official_md5']:
                return
        raise ValueError(f'Existing file has a different MD5 and was retained: {current}')
    with NamedTemporaryFile(prefix=published.stem + '-', suffix='.fetch',
                            dir=published.parent, delete=False) as temp:
        transfer = Path(temp.name)
        try:
            url = entry['url']
            if urlsplit(url).hostname != 'udid.nmpa.gov.cn':
                raise ValueError('Unexpected official attachment host')
            with requests.get(url, stream=True, timeout=(8, 45), allow_redirects=False) as response:
                response.raise_for_status()
                if response.status_code != 200:
                    raise ValueError(f'Expected full response, HTTP {response.status_code}')
                for block in response.iter_content(1024**2):
                    temp.write(block)
            temp.flush()
            with transfer.open('rb') as stream:
                if digest_pair(stream)[0] != entry['official_md5']:
                    raise ValueError('Official UDI attachment MD5 does not match')
            transfer.replace(pending)
        finally:
            transfer.unlink(missing_ok=True)


def main():
    parser = ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument('day', nargs='?', type=date.fromisoformat)
    target.add_argument('--release', help='Official UDI full, monthly, weekly or daily ZIP filename')
    args = parser.parse_args()
    archive_name = args.release or args.day.strftime('UDID_DAY_UPDATE_%Y%m%d.zip')
    if not PACKAGE_NAME.fullmatch(archive_name):
        parser.error('Invalid official UDI package filename')
    sys.path.insert(0, str(UDI))
    import requests
    from verify_udi import digest_pair, published_releases

    try:
        publication = check_registry(args.day or date.today())
        entry = published_releases(publication).get(archive_name)
        if entry is None:
            print('所选原包未列在当前官网下载目录，已保存本次目录和报数。')
            return 2
        download(entry, digest_pair, requests)
        subprocess.run([sys.executable, '-u', str(UDI / 'verify_udi.py'),
                        '--publication-dir', str(publication), '--release', archive_name], check=True)
        receipt = UDI / 'verification' / archive_name.replace('.zip', '.json')
        result = json.loads(receipt.read_text())
        print(f'官网标注 {result["official_count"]:,} 条，XML 实数 {result["xml_products"]:,} 条。{receipt}')
        return 0 if result['official_count_matches'] else 3
    except (ValueError, OSError, requests.RequestException, subprocess.SubprocessError) as error:
        parser.exit(1, f'{error}\n')


if __name__ == '__main__':
    raise SystemExit(main())
