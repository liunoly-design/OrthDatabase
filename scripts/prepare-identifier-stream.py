#!/usr/bin/env python3
"""Prepare task 14 manifests and record streams from verified, offline identifier sources."""

import argparse
from collections import defaultdict
from hashlib import sha256
import json
from pathlib import Path
import re
import shutil
import sqlite3
import tempfile
from xml.etree import ElementTree as ET
from zipfile import ZipFile


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), default=str)


def digest(path):
    with path.open("rb") as source:
        result = sha256()
        while chunk := source.read(1024 * 1024):
            result.update(chunk)
        return result.hexdigest()


def text_fields(fields):
    return [[label, value if isinstance(value, str) else "" if value is None else encode(value)]
            for label, value in fields]


def record(position, fields, issue=None):
    return {"position": position, "fields": fields, **({"issue": issue} if issue else {})}


def xml_value(node):
    if not len(node):
        return node.text or ""
    children = defaultdict(list)
    for child in node:
        children[child.tag].append(xml_value(child))
    return {key: values[0] if len(values) == 1 else values for key, values in children.items()}


def xml_devices(source, member):
    ordinal = 0
    pending = b""
    close = b"</device>"
    while chunk := source.read(1024 * 1024):
        frames = (pending + chunk).split(close)
        pending = frames.pop()
        if len(pending) > 4 * 1024 * 1024:
            raise ValueError(f"Unsupported XML framing: {member}")
        for frame in frames:
            ordinal += 1
            position = {"member": member, "record": ordinal}
            start = frame.rfind(b"<device>")
            try:
                if start < 0:
                    raise ET.ParseError("missing device element")
                node = ET.fromstring(frame[start:] + close)
                # Contact fields remain in the byte-preserved original.
                entries = [(child.tag, xml_value(child)) for child in node if child.tag != "contactList"]
                issue = "设备 XML 的直接字段重复" if len(dict(entries)) != len(entries) else None
                yield record(position, text_fields(entries), issue)
            except ET.ParseError:
                yield record(position, [["XML", "原始字节见 ZIP"]], "原始 device XML 含非法字符或结构")
    if b"<device" in pending.replace(b"<devices", b""):
        raise ValueError(f"Truncated device in {member}")


def archive_devices(archive, selected, verified, matched, prefix=""):
    seen = set()
    for member in archive.infolist():
        name = prefix + member.filename
        if member.is_dir() or not name.lower().endswith((".zip", ".xml")):
            continue
        if name in seen:
            raise ValueError(f"Duplicate archive member: {name}")
        seen.add(name)
        if selected and name not in selected and not any(value.startswith(name + "/") for value in selected):
            continue
        if name.lower().endswith(".zip"):
            with archive.open(member) as entry, tempfile.TemporaryFile() as nested:
                shutil.copyfileobj(entry, nested, length=1024 * 1024)
                with ZipFile(nested) as container:
                    yield from archive_devices(container, selected, verified, matched, name + "/")
        else:
            if name not in verified:
                raise ValueError(f"XML member has no verified count: {name}")
            matched.add(name)
            count = 0
            with archive.open(member) as entry:
                for count, row in enumerate(xml_devices(entry, name), 1):
                    yield row
            if count != verified[name]:
                raise ValueError(f"Verified XML count {verified[name]} differs from {count}: {name}")


def prepare_zip(args, release):
    verified = {entry["member"]: entry["rows"] for entry in release.get("full_parts", [])}
    for release_day in release.get("daily_archives", {}).values():
        prefix = release_day.get("nested_archive")
        if prefix:
            verified.update({prefix + "/" + entry["member"]: entry["rows"] for entry in release_day["parts"]})
    selected = set(args.member)
    expected = selected or set(verified)
    if not expected or not expected <= verified.keys():
        raise ValueError(f"Selected XML member is absent from the verified inventory: {expected - verified.keys()}")
    matched = set()
    with ZipFile(args.original) as archive:
        yield from archive_devices(archive, expected, verified, matched)
    if expected != matched:
        raise ValueError(f"Verified XML members missing from ZIP: {expected - matched}")


def json_rows(args):
    data = json.loads(args.original.read_text(encoding="utf-8"))
    rows = data[args.rows_key] if args.rows_key else data
    if args.row and max(args.row) > len(rows):
        raise ValueError("Requested row is absent from the original response")
    for index, row in enumerate(rows, 1):
        if args.row and index not in args.row:
            continue
        fields = text_fields(row.items())
        position = {"page": args.page, "row": index} if args.page else {"record": index}
        id_fields = ("primaryDeviceId", "deviceRecordKey") if args.kind == "page" else ("code", "udi_di")
        issue = "原始标识必须为文本" if any(key in row and row[key] is not None and not isinstance(row[key], str)
                                         for key in id_fields) else None
        yield record(position, fields, issue)


def workbook_rows(args):
    from openpyxl import load_workbook
    from openpyxl.utils import get_column_letter

    book = load_workbook(args.original, read_only=True)
    try:
        sheet = book[args.sheet]
        rows = enumerate(sheet.iter_rows(), 1)
        for index, row in rows:
            if index == args.header:
                labels = [cell.value for cell in row]
                present = [label for label in labels if label is not None]
                if len(set(present)) != len(present) or not all(isinstance(label, str) for label in present):
                    raise ValueError("Expected unique, text headers in the source sheet")
                column = labels.index(args.code_column)
                break
        else:
            raise ValueError("Header row absent")
        di_columns = [i for i, label in enumerate(labels) if label in ("udi_di", "UDI-DI", "最小销售单元产品标识")]
        for index, row in rows:
            values = [cell.value for cell in row]
            if all(value is None for value in values):
                continue
            position = {"sheet": args.sheet, "row": index, "cell": f"{get_column_letter(column + 1)}{index}"}
            issue = ("原表编码或 UDI-DI 并非文本单元格"
                     if any(values[i] is not None and (not isinstance(values[i], str) or row[i].data_type == "f")
                            for i in [column, *di_columns]) else None)
            yield record(position, text_fields((label, value) for label, value in zip(labels, values) if label), issue)
    finally:
        book.close()


def coverage_rows(path):
    db = sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)
    try:
        rows = db.execute("""
            WITH counts AS (
                SELECT substr(code,1,20) code_20, count(*) observed_27_count
                FROM observed GROUP BY substr(code,1,20)
            ), parents AS (
                SELECT code_20 FROM counts UNION SELECT code_20 FROM parent_coverage
            )
            SELECT parents.code_20, coalesce(counts.observed_27_count, 0),
                   CASE WHEN official_pdf_page IS NULL THEN 'absent' ELSE 'present' END,
                   official_pdf_page, official_pdf_row, official_level_1,
                   parent_coverage.observed_27_count
            FROM parents LEFT JOIN parent_coverage USING (code_20) LEFT JOIN counts USING (code_20)
            ORDER BY parents.code_20
        """)
        labels = ["code_20", "observed_27_count", "reported_parent", "official_pdf_page", "official_pdf_row", "official_level_1"]
        for index, row in enumerate(rows, 1):
            if row[-1] is not None and row[1] != row[-1]:
                raise ValueError(f"SQLite parent coverage is inconsistent for {row[0]}")
            yield record({"sheet": "observed + parent_coverage", "row": index}, text_fields(zip(labels, row)))
    finally:
        db.close()


def prepare(args):
    args.output.mkdir(parents=True, exist_ok=True)
    actual = digest(args.original)
    if args.sha256 and args.sha256.lower() != actual:
        raise ValueError("Original SHA-256 differs from the verified source")
    source = {"name": args.original.name, "sha256": actual}
    controlled = args.output / source["name"]
    if controlled.exists() and digest(controlled) != actual:
        raise ValueError(f"Different controlled original already exists: {controlled}")
    if not controlled.exists():
        with tempfile.TemporaryDirectory(dir=args.output) as tmp:
            copy = Path(tmp) / source["name"]
            shutil.copyfile(args.original, copy)
            if digest(copy) != actual:
                raise ValueError("Original changed while preparing its controlled copy")
            copy.replace(controlled)
    args.original = controlled
    if args.kind == "zip":
        inventory = json.loads(args.verification.read_text(encoding="utf-8"))
        release, = [item for item in inventory["releases"] if item["name"] == args.original.name]
        if actual != release["sha256"] or not release.get("official_md5"):
            raise ValueError("ZIP fails the verified inventory fingerprint check")
        full = args.original.name.startswith("UDID_FULL_")
        source.update(publisher="国家药品监督管理局", version=release["published"], url=release["url"],
                      notice="https://udi.nmpa.gov.cn/download.html", officialMd5=release["official_md5"],
                      scope="官方全量" if full else "官方增量")
        parser = "nmpa-udi-full/1" if full else "nmpa-udi-incremental/1"
        rows = prepare_zip(args, release)
    else:
        source.update(publisher=args.publisher, version=args.version, url=args.url, scope=args.scope)
        if args.notice:
            source["notice"] = args.notice
        if args.kind == "coverage":
            parser = "nhsa-27-coverage/1"
            rows = coverage_rows(args.original)
        elif args.kind == "reconciliation":
            parser = "nmpa-udi-reconciliation/1"
            data = json.loads(args.original.read_text(encoding="utf-8"))
            rows = iter([record({"record": 1}, text_fields(data.items()))])
        else:
            parser = "nmpa-udi-page/1" if args.kind == "page" else "nhsa-27-observation/1"
            rows = workbook_rows(args) if args.sheet else json_rows(args)

    prefix = sha256(encode([source["url"], source["version"], actual, parser]).encode()).hexdigest()[:16]
    batch = []
    first = 1
    prepared = []
    with tempfile.TemporaryDirectory(dir=args.output) as tmp:
        pending = Path(tmp)
        for row in rows:
            batch.append(row)
            if len(batch) >= args.shard_rows:
                prepared.append(write_shard(pending, prefix, source, parser, batch, first))
                first += len(batch)
                batch.clear()
        if batch:
            prepared.append(write_shard(pending, prefix, source, parser, batch, first))
        elif first == 1:
            raise ValueError("No source records selected")
        for derived, manifest in prepared:
            derived.replace(args.output / derived.name)
            manifest.replace(args.output / manifest.name)
            print(args.output / manifest.name, flush=True)


def write_shard(tmp, prefix, source, parser, batch, first):
    part = sha256(encode([first, batch[0]["position"], batch[-1]["position"]]).encode()).hexdigest()[:16]
    base = f"{prefix}-{part}"
    name = base + ".ndjson"
    with (tmp / name).open("w", encoding="utf-8", newline="\n") as stream:
        for row in batch:
            stream.write(encode(row) + "\n")
    derived = {"name": name, "sha256": digest(tmp / name)}
    manifest = {"format": "orth-stream-intake/1", "source": source, "parserVersion": parser,
                "shard": {"id": part, "first": first, "last": first + len(batch) - 1}, "records": derived}
    members = {row["position"].get("member") for row in batch}
    if len(members) == 1 and None not in members:
        manifest["shard"]["member"] = members.pop()
    target = tmp / (base + ".json")
    target.write_text(encode(manifest) + "\n", encoding="utf-8")
    return tmp / name, target


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("kind", choices=["zip", "page", "observation", "coverage", "reconciliation"])
    parser.add_argument("original", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--verification", type=Path)
    parser.add_argument("--member", action="append", default=[])
    parser.add_argument("--url")
    parser.add_argument("--notice")
    parser.add_argument("--sha256")
    parser.add_argument("--publisher")
    parser.add_argument("--version")
    parser.add_argument("--scope")
    parser.add_argument("--rows-key", default="rows")
    parser.add_argument("--row", action="append", type=int, default=[])
    parser.add_argument("--page", type=int)
    parser.add_argument("--sheet")
    parser.add_argument("--header", type=int, default=1)
    parser.add_argument("--code-column")
    parser.add_argument("--shard-rows", type=int, default=5000)
    args = parser.parse_args()
    if not 1 <= args.shard_rows <= 10000:
        parser.error("shard rows must be between 1 and 10000")
    if args.kind == "zip" and not args.verification:
        parser.error("ZIP requires the verified release inventory")
    if args.kind != "zip" and not all((args.url, args.publisher, args.version, args.scope)):
        parser.error("source URL, publisher, version and scope are required")
    if args.sheet and (args.header < 1 or not args.code_column or args.kind != "observation"):
        parser.error("workbook observations require a sheet, original header row and code column")
    if any(row < 1 for row in args.row) or (args.page is not None and args.page < 1):
        parser.error("source position must be positive")
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._-]{0,170}", args.original.name):
        parser.error("use an ASCII original filename in the controlled directory")
    prepare(args)


if __name__ == "__main__":
    main()
