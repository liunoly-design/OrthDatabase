#!/usr/bin/env python3
"""Extract selected NMPA device rows into the operations intake manifest."""
import argparse
import collections
import hashlib
import json
from pathlib import Path
import sys
import xml.etree.ElementTree as ET
import zipfile


def fingerprints(path):
    sha256 = hashlib.sha256()
    md5 = hashlib.md5(usedforsecurity=False)
    with path.open("rb") as original:
        while chunk := original.read(1024 * 1024):
            sha256.update(chunk)
            md5.update(chunk)
    return sha256.hexdigest(), md5.hexdigest()


def xml_value(node):
    children = collections.defaultdict(list)
    for child in node:
        if child.tag != "contactList":
            children[child.tag].append(xml_value(child))
    if not len(node):
        return node.text or ""
    return {key: values[0] if len(values) == 1 else values for key, values in children.items()}


def devices(original, registrant):
    marker = registrant.encode("utf-8") if registrant else None
    with zipfile.ZipFile(original) as archive:
        for member in archive.infolist():
            if not member.filename.lower().endswith(".xml"):
                continue
            if member.file_size > 128 * 1024 * 1024 or Path(member.filename).name != member.filename:
                raise ValueError(f"unsupported XML member: {member.filename}")
            with archive.open(member) as source:
                pending = b""
                ordinal = 0
                delimiter = b"</device>"
                while chunk := source.read(2 * 1024 * 1024):
                    parts = (pending + chunk).split(delimiter)
                    pending = parts.pop()
                    if len(pending) > 4 * 1024 * 1024:
                        raise ValueError(f"unsupported device framing: {member.filename}")
                    for part in parts:
                        ordinal += 1
                        if marker and marker not in part:
                            continue
                        offset = part.rfind(b"<device>")
                        if offset < 0:
                            raise ValueError(f"missing device start: {member.filename} #{ordinal}")
                        node = ET.fromstring(part[offset:] + delimiter)
                        if registrant and node.findtext("ylqxzcrbarmc") != registrant:
                            continue
                        yield member.filename, ordinal, node


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--release", required=True)
    parser.add_argument("--advertised-md5", required=True)
    parser.add_argument("--registrant", default="")
    parser.add_argument("--exclude-di", action="append", default=[])
    parser.add_argument("--limit", type=int, default=1000)
    args = parser.parse_args()
    if not 1 <= args.limit <= 10000 or args.output.resolve() == args.archive.resolve():
        parser.error("use a separate output file and a limit between 1 and 10000")
    sha256, md5 = fingerprints(args.archive)
    if md5 != args.advertised_md5.lower():
        parser.error("the ZIP does not match the published MD5")
    selected = []
    excluded = set(args.exclude_di)
    seen = set()
    for member, ordinal, device in devices(args.archive, args.registrant):
        di = device.findtext("zxxsdycpbs")
        identity = tuple(device.findtext(field) for field in
                         ("zxxsdycpbs", "cpbsbmtxmc", "versionNumber", "correctionNumber", "deviceRecordKey"))
        if not di or di in excluded or identity in seen:
            continue
        seen.add(identity)
        selected.append({"member": member, "ordinal": ordinal, "device": xml_value(device)})
        if len(selected) == args.limit:
            break
    if not selected:
        parser.error("no matching device records")
    payload = {"format": "nmpa-udi-package/1", "release": args.release, "archiveSha256": sha256,
               "advertisedMd5": md5, "records": selected}
    args.output.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"Extracted {len(selected)} device records · SHA-256 {sha256}", file=sys.stderr)


if __name__ == "__main__":
    main()
