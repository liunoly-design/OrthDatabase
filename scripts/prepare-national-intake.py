#!/usr/bin/env python3
"""Read pinned national procurement originals and prepare task-14 shards."""

import argparse
from collections import Counter
from hashlib import file_digest, sha256
import json
from itertools import chain, islice
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from lxml import etree, html

XLSX = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
OFFICE = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
PACKAGE = "{http://schemas.openxmlformats.org/package/2006/relationships}"
WORD = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
PARSER_VERSION = "national-orthopedic/1"
SHARD_SIZE = 100_000
SELECTED = "招标范围内-中选"
SPINE_CANCELLED_SYSTEMS = {
    "胸腰椎后路开放钉棒固定融合系统",
    "胸腰椎后路微创钉棒固定融合系统",
    "椎体后凸成形系统",
    "椎体成形系统",
}
PROFILES = Path(__file__).with_name("national-intake-sources.json")
PRICE = re.compile(r"\d{1,10}(?:\.\d{1,2})?")
COORDINATE = re.compile(r"([A-Z]{1,3})([1-9]\d*)")


def as_json(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def digest(path):
    with path.open("rb") as stream:
        return file_digest(stream, "sha256").hexdigest()


def copy_verified(archive, source, destination):
    original = (archive / source["file"]).resolve(strict=True)
    if not original.is_relative_to(archive) or not original.is_file():
        raise ValueError(f"原件路径超出归档范围：{source['file']}")
    shutil.copyfile(original, destination)
    if digest(destination) != source["sha256"]:
        raise ValueError(f"原件 SHA-256 不符：{source['file']}")


def elements(archive, member, tag):
    with archive.open(member) as stream:
        for _, element in etree.iterparse(stream, tag=tag, resolve_entities=False,
                                          load_dtd=False, no_network=True):
            yield element
            element.clear()
            while element.getprevious() is not None:
                del element.getparent()[0]


def xml_root(archive, member, limit=8 * 1024 * 1024):
    with archive.open(member) as content:
        data = content.read(limit + 1)
    if len(data) > limit:
        raise ValueError(f"XML 清单超出大小限制：{member}")
    return etree.fromstring(data, parser=etree.XMLParser(resolve_entities=False, no_network=True))


def rich_text(element):
    if element is None:
        return ""
    plain = element.find(XLSX + "t")
    if plain is not None:
        return plain.text or ""
    return "".join(run.findtext(XLSX + "t", "") for run in element.iterchildren(XLSX + "r"))


def sheet_members(archive):
    relation_file = "xl/_rels/workbook.xml.rels"
    relationships = {item.get("Id"): item.get("Target") for item in xml_root(archive, relation_file)
                     if item.tag == PACKAGE + "Relationship" and item.get("Type", "").endswith("/worksheet")}
    for sheet in xml_root(archive, "xl/workbook.xml").findall(f"{XLSX}sheets/{XLSX}sheet"):
        target = relationships[sheet.get(OFFICE + "id")]
        path = PurePosixPath(target.lstrip("/")) if target.startswith("/") else PurePosixPath("xl", target)
        if ".." in path.parts or not path.is_relative_to("xl/worksheets"):
            raise ValueError(f"未支持的工作表成员：{path}")
        yield sheet.get("name"), str(path)


def sheet_rows(archive, member, strings):
    previous = 0
    for row in elements(archive, member, XLSX + "row"):
        number = int(row.get("r"))
        if not previous < number <= 1_048_576:
            raise ValueError(f"工作表原行号无效：{member} {number}")
        previous = number
        values = []
        formulas = []
        for cell in row.iterchildren(XLSX + "c"):
            kind = cell.get("t")
            value = cell.findtext(XLSX + "v")
            formula = cell.find(XLSX + "f") is not None
            if value is None and kind != "inlineStr" and not formula:
                continue
            coordinate = cell.get("r")
            match = COORDINATE.fullmatch(coordinate or "")
            if not match or int(match[2]) != number:
                raise ValueError(f"单元格回查位置无效：{member} {coordinate}")
            index = 0
            for letter in match[1]:
                index = index * 26 + ord(letter) - 64
            if not len(values) < index <= 16384:
                raise ValueError(f"单元格列位置无效：{member} {coordinate}")
            if formula or kind == "e":
                formulas.append(coordinate)
            if kind == "inlineStr":
                value = rich_text(cell.find(XLSX + "is"))
            elif kind == "s":
                value = strings[int(value)]
            values.extend([""] * (index - len(values) - 1))
            values.append(value or "")
        if formulas or any(value.strip() for value in values):
            yield number, values, formulas


def xlsx_sheets(path):
    with ZipFile(path) as archive:
        strings = []
        if "xl/sharedStrings.xml" in archive.namelist():
            if archive.getinfo("xl/sharedStrings.xml").file_size > 256 * 1024 * 1024:
                raise ValueError("共享字符串原表超过 256 MiB")
            strings = [rich_text(element) for element in elements(archive, "xl/sharedStrings.xml", XLSX + "si")]
        for name, member in sheet_members(archive):
            yield name, sheet_rows(archive, member, strings)


def word_sheets(path, specs):
    with ZipFile(path) as archive:
        root = xml_root(archive, "word/document.xml")
        tables = root.findall(f"{WORD}body/{WORD}tbl")
        if len(tables) != len(specs):
            raise ValueError("Word 原件表数与核验清单不符")
        for spec, table in zip(specs, tables, strict=True):
            def rows():
                for number, row in enumerate(table.findall(WORD + "tr"), 1):
                    yield number, ["\n".join("".join(p.itertext(tag=WORD + "t")) for p in cell.findall(WORD + "p"))
                                   for cell in row.findall(WORD + "tc")], []
            yield spec["name"], rows()


def positive(value):
    value = value.strip()
    return PRICE.fullmatch(value) is not None and float(value) > 0


def excel_col(index):
    letters = ""
    index += 1
    while index:
        index, digit = divmod(index - 1, 26)
        letters = chr(65 + digit) + letters
    return letters


def required(header, *labels):
    if any(label not in header for label in labels):
        raise ValueError(f"原表字段与来源契约不符：{labels} / {header}")


def sheet_policy(role, header, products):
    # Only coordinate columns are projected. The full raw fields are always sent to intake.
    columns = {label.strip(): i for i, label in enumerate(header)}
    key_label, price_label = None, None
    if role == "trauma-product":
        required(columns, "部件编号", "申报企业", "注册证号", "是否中选部件", "中选价格", "中选部件价格", "伴随服务价格")
        key_label, price_label = "部件编号", "中选部件价格"
    elif role == "trauma-specification":
        required(columns, "27位码", "部件编号", "注册证号", "是否中选", "挂网价格", "中选价格", "中选部件价格", "伴随服务价格")
        key_label, price_label = "27位码", "中选部件价格"
    elif role == "allocation":
        required(columns, "医院编号", "协议采购量（合计总量）")
    elif role == "cancellation-qualification":
        required(columns, "申报企业", "医疗器械注册人", "品种（产品系统类别）")
    elif role.endswith("-specification"):
        key_label = next((label for label in ("规格型号编号", "规格型号主键",
                          "规格型号编号\n（规格型号唯一标识）") if label in columns), None)
        component_label = "部件编号" if "部件编号" in columns else "部件编号（部件唯一标识）"
        required(columns, key_label, component_label)
    elif role.endswith("-system"):
        required(columns, "主键唯一标识", "产品系统编码", "申报企业", "部件编号", "中选部件价格")
        key_label = "主键唯一标识"
        price_label = "中选部件价格"
    elif role == "joint-product":
        required(columns, "部件编号", "申报企业", "注册证号")
        key_label = "部件编号"
    elif role == "spine-other":
        required(columns, "部件编号（部件唯一标识）", "是否中选")
        key_label = "部件编号（部件唯一标识）"
        price_label = "最高挂网价格" if "最高挂网价格" in columns else None
    elif role == "sports-product":
        required(columns, "部件编号（部件唯一标识）", "是否中选部件", "中选部件价格")
        key_label = "部件编号（部件唯一标识）"
        price_label = "中选部件价格"
    elif role.endswith(("-award", "-supplement")):
        prices = [label for label in columns if label in ("中选价格", "中选价格（元）", "中选价格/供应价格",
                  "中选价格/供应价格（元）", "申报产品类别中选价格（元）", "申报产品系统类别中选价格")]
        if len(prices) != 1:
            raise ValueError(f"无法唯一定位中选价格列：{header}")
        price_label = prices[0]
    else:
        raise ValueError(f"未识别原表类型：{role}")

    def make_row(values, formulas):
        raw_key = values[columns[key_label]] if key_label else ""
        key = f"{role}:{raw_key}" if raw_key.strip() and len(raw_key) < 450 else None
        price = values[columns[price_label]] if price_label else ""
        cell = excel_col(columns[price_label]) if price_label else None
        issue = None
        if role == "trauma-product" and key:
            products.setdefault(raw_key, []).append(tuple(values[columns[label]] for label in
                ("注册证号", "是否中选部件", "中选价格", "中选部件价格", "伴随服务价格")))
        if formulas:
            issue = "原件含公式或错误单元格，须复核：" + "、".join(formulas[:15])
        elif key_label and not key:
            issue = "原件缺少可回查业务标识"
        elif role.startswith("trauma-"):
            status = values[columns["是否中选部件" if role == "trauma-product" else "是否中选"]]
            if status != SELECTED:
                issue = "原件状态未标为正式中选：" + status
            elif not positive(price):
                issue = "未列可核实的正数中选部件价"
            elif role == "trauma-specification":
                if re.fullmatch(r"C03\d{24}", raw_key) is None:
                    issue = "原表医保品规编码不完整"
                else:
                    detail = tuple(values[columns[label]] for label in
                        ("注册证号", "是否中选", "中选价格", "中选部件价格", "伴随服务价格"))
                    links = products.get(values[columns["部件编号"]], ())
                    if not detail[0] or links.count(detail) != 1:
                        issue = "原表品规缺少唯一同证、同中选状态、同金额及服务费的产品表依据"
        elif role == "cancellation-qualification" and values[columns["品种（产品系统类别）"]] not in SPINE_CANCELLED_SYSTEMS:
            issue = "同一附件另列的输尿管介入品种，须查其独立采购项目"
        elif role == "sports-product" and (values[columns["是否中选部件"]] != SELECTED or not positive(price)):
            issue = "未核得明确的正式中选部件金额"
        elif role.endswith(("-award", "-supplement")) and not price.strip():
            issue = "原件未披露金额"
        return key, cell, issue

    return make_row


def manifest_for(source, shard_id, first, count, records_name, checksum, context):
    return {
        "format": "orth-stream-intake/1",
        "source": {field: source[field] for field in ("name", "publisher", "version", "url", "sha256")}
                  | {"notice": source["notice"]["url"]},
        "parserVersion": PARSER_VERSION,
        "shard": {"id": source.get("shardPrefix", "") + shard_id, "first": first, "last": first + count - 1},
        "records": {"name": records_name, "sha256": checksum},
        "nationalProcurement": {
            **{field: source[field] for field in
               ("round", "rounds", "region", "effectiveOn", "effectiveTo", "effectiveEvidence", "event", "notice", "package")
               if field in source},
            **context,
        },
    }


def write_shard(workdir, source, spec, sheet_index, start, rows, header, policy):
    shard_id = f"sheet-{sheet_index:02d}-row-{start:07d}"
    record_path = workdir / (shard_id + ".ndjson")
    count = 0
    checksum = sha256()
    issues = Counter()
    with record_path.open("wb") as output:
        for number, values, formulas in rows:
            if len(values) > len(header):
                raise ValueError(f"数据行超出已核对的表头：{spec['name']}!{number}")
            values += [""] * (len(header) - len(values))
            key, column, issue = policy(values, formulas)
            position = {"sheet": spec["name"], "row": number}
            if column:
                position["cell"] = f"{column}{number}"
            row = {"position": position, "fields": list(zip(header, values, strict=True))}
            if key:
                row["key"] = key
            if issue:
                row["issue"] = issue
                issues[issue] += 1
            line = (as_json(row) + "\n").encode()
            checksum.update(line)
            output.write(line)
            count += 1
    manifest = manifest_for(source, shard_id, start, count, record_path.name, checksum.hexdigest(),
                            {"sheet": spec["name"], "rowRole": spec["role"]})
    manifest_path = workdir / (shard_id + ".json")
    manifest_path.write_text(as_json(manifest) + "\n", encoding="utf-8")
    return count, issues


def prepare(archive, output, profile):
    final = output / profile["id"]
    if final.exists():
        raise ValueError(f"分片目录已存在：{final}")
    with TemporaryDirectory(prefix=".national-intake-", dir=output) as temporary:
        workdir = Path(temporary) / profile["id"]
        workdir.mkdir()
        extension = Path(profile["file"]).suffix
        original = workdir / ("original" + extension)
        copy_verified(archive, profile, original)
        notice = profile["notice"] | {"name": "notice" + Path(profile["notice"]["file"]).suffix}
        copy_verified(archive, notice, workdir / notice["name"])
        notice.pop("file")
        package = None
        if "package" in profile:
            original_package = profile["package"]
            name = "package" + Path(original_package["file"]).suffix
            copy_verified(archive, original_package, workdir / name)
            with subprocess.Popen(["bsdtar", "-xOf", str(workdir / name), original_package["member"]],
                                  stdout=subprocess.PIPE) as extract:
                extracted = file_digest(extract.stdout, "sha256").hexdigest()
                if extract.wait() != 0 or extracted != profile["sha256"]:
                    raise ValueError(f"原包成员和工作簿的 SHA-256 不一致：{original_package['member']}")
            package = {"name": name, "sha256": original_package["sha256"], "member": original_package["member"]}
        source = profile | {"name": original.name, "notice": notice, "package": package}
        if extension == ".html":
            prepare_notice(workdir, original, source)
            workdir.rename(final)
            return
        sheets = xlsx_sheets(original) if extension == ".xlsx" else word_sheets(original, profile["sheets"])
        offset = 1
        products = {}
        reports = {}
        # Every manifest's ordinals are contiguous across the entire original, independent of its physical row numbers.
        for sheet_index, ((name, rows), spec) in enumerate(zip(sheets, profile["sheets"], strict=True), 1):
            if name != spec["name"]:
                raise ValueError(f"原件工作表名称与核验清单不符：{name} / {spec['name']}")
            expected_header_row = spec.get("headerRow", 1)
            header_row, header, formulas = next(next_row for next_row in rows if next_row[0] >= expected_header_row)
            if header_row != expected_header_row or formulas or not all(label.strip() for label in header):
                raise ValueError(f"无法确认原表表头：{name} {header_row} {header}")
            policy = sheet_policy(spec["role"], header, products)
            count, issues = 0, Counter()
            while batch := next(rows, None):
                read, rejected = write_shard(workdir, source, spec, sheet_index, offset,
                    chain((batch,), islice(rows, SHARD_SIZE - 1)), header, policy)
                count += read
                issues.update(rejected)
                offset += read
            if count != spec["rows"]:
                raise ValueError(f"原件行数与核验清单不符：{name} {count} / {spec['rows']}")
            reports[name] = {"rows": count, "missing": dict(issues)}
            print(as_json({"profile": profile["id"], "sheet": name, **reports[name]}), flush=True)
        (workdir / "reconciliation.json").write_text(as_json(reports) + "\n", encoding="utf-8")
        workdir.rename(final)


def prepare_notice(workdir, original, source):
    section = source["paragraphs"]
    page = html.fromstring(original.read_text(encoding="utf-8"))
    paragraphs = page.xpath(section["selector"])
    records = []
    for number, marker in section["rows"]:
        if number > len(paragraphs):
            raise ValueError("公告原文段落位置超出范围")
        text = paragraphs[number - 1].text_content().strip()
        if marker not in text:
            raise ValueError(f"公告原文与已核验段落不符：{number} {marker}")
        records.append({"position": {"record": number}, "fields": [["公告原文", text]]})
    content = "".join(as_json(row) + "\n" for row in records).encode()
    (workdir / "notice.ndjson").write_bytes(content)
    manifest = manifest_for(source, "notice-paragraphs", 1, len(records), "notice.ndjson", sha256(content).hexdigest(),
                            {"paragraphSelector": section["selector"], "rowRole": "notice"})
    (workdir / "sheet-01-row-0000001.json").write_text(as_json(manifest) + "\n", encoding="utf-8")
    print(as_json({"profile": source["id"], "paragraphs": len(records)}), flush=True)


def trauma_price_rows(original, locations):
    profile = json.loads(PROFILES.read_text(encoding="utf-8"))[0]
    if profile["id"] != "qinghai-trauma" or digest(original) != profile["sha256"]:
        raise ValueError("青海创伤原表 SHA-256 不符")
    wanted = {}
    for location in locations:
        match = re.fullmatch(r"(规格型号表[123])!([2-9]|[1-9]\d{1,6})", location)
        if not match or int(match[2]) > 1_048_576:
            raise ValueError(f"请用规格型号表及原行号定位候选：{location}")
        wanted.setdefault(match[1], set()).add(int(match[2]))
    tables = {}
    for name, records in xlsx_sheets(original):
        if name == "产品表":
            wanted_rows, width = None, 28
        elif name in wanted:
            wanted_rows, width = wanted[name] | {1}, 26
        else:
            continue
        table = tables.setdefault(name, [])
        for number, values, formulas in records:
            if wanted_rows is not None:
                if number > max(wanted_rows):
                    break
                if number not in wanted_rows:
                    continue
            if formulas or len(values) > width:
                raise ValueError(f"价格候选原表行不支持公式或错误值：{name}!{number}")
            table.append({"number": number, "cells": values + [""] * (width - len(values))})
            if wanted_rows is not None and len(table) == len(wanted_rows):
                break
    if digest(original) != profile["sha256"]:
        raise ValueError("读取价格候选时原表发生变化")
    result = {}
    header, *products = tables["产品表"]
    required(set(header["cells"]), "部件编号", "注册证号", "是否中选部件", "中选部件价格")
    by_part = {}
    for product in products:
        cells = product["cells"]
        if cells[24] == SELECTED:
            by_part.setdefault((cells[3], cells[11]), []).append(product)
    for sheet, numbers in wanted.items():
        header, *data = tables[sheet]
        if {row["number"] for row in data} != numbers:
            raise ValueError(f"原表定位缺行：{sheet}")
        required(set(header["cells"]), "27位码", "部件编号", "注册证号", "中选部件价格")
        for row in data:
            linked = by_part.get((row["cells"][1], row["cells"][12]), [])
            result[f'{sheet}!{row["number"]}'] = {
                "header": header, "row": row, "product": linked[0] if len(linked) == 1 else None
            }
    return result


def main():
    if sys.argv[1:2] == ["--trauma-price-rows"]:
        if not 4 <= len(sys.argv) <= 103:
            raise ValueError("请提供原表和 1 至 100 个规格型号表行")
        print(as_json(trauma_price_rows(Path(sys.argv[2]), sys.argv[3:])))
        return
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("profiles", nargs="+")
    args = parser.parse_args()
    profiles = {profile["id"]: profile for profile in json.loads(PROFILES.read_text(encoding="utf-8"))}
    release_shards = [(profile["publisher"], profile["version"], profile["url"], profile.get("shardPrefix"))
                      for profile in profiles.values()]
    if len(release_shards) != len(set(release_shards)):
        raise ValueError("同公告附件地址和版次中的不同原表须区分分片 ID")
    invalid = set(args.profiles) - profiles.keys()
    if invalid:
        parser.error(f"未知来源 {sorted(invalid)}，可选：{', '.join(profiles)}")
    archive = args.archive.resolve(strict=True)
    output = args.output.resolve()
    if output.is_relative_to(archive) or archive.is_relative_to(output):
        parser.error("输出必须位于独立留档目录")
    output.mkdir(parents=True, exist_ok=True)
    for name in args.profiles:
        prepare(archive, output, profiles[name])


if __name__ == "__main__":
    main()
