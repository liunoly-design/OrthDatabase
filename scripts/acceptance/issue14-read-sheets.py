#!/usr/bin/env python3
"""Read only reviewed source ranges without expanding the full 185 MB workbook in memory."""
import json
import re
import sys
from pathlib import Path
from zipfile import ZipFile
from xml.etree import ElementTree as ET

NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
REL = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
PKG = "{http://schemas.openxmlformats.org/package/2006/relationships}"


def records(zip_file, entry, tag):
    with zip_file.open(entry) as data:
        root = None
        for event, obj in ET.iterparse(data, events=("start", "end")):
            if root is None:
                root = obj
            if event == "end" and obj.tag == NS + tag:
                yield obj
                obj.clear()
                # Drop parsed children from the document rather than retaining one element per row.
                root.clear()


def workbook_path(zip_file, sheet_name):
    book = ET.fromstring(zip_file.read("xl/workbook.xml"))
    rels = ET.fromstring(zip_file.read("xl/_rels/workbook.xml.rels"))
    paths = {entry.get("Id"): entry.get("Target") for entry in rels.findall(PKG + "Relationship")}
    sheet = next(row for row in book.find(NS + "sheets") if row.get("name") == sheet_name)
    path = paths[sheet.get(REL + "id")]
    return path.lstrip("/") if path.startswith("/") else "xl/" + path


def column_index(address):
    index = 0
    for char in re.match(r"[A-Z]+", address)[0]:
        index = index * 26 + ord(char) - 64
    return index - 1


def read_rows(zip_file, sheet_name, end, width, extra=()):
    rows = []
    for row in records(zip_file, workbook_path(zip_file, sheet_name), "row"):
        number = int(row.get("r"))
        if number > max((end, *extra)):
            break
        if number > end and number not in extra:
            continue
        cells = [""] * width
        for cell in row.findall(NS + "c"):
            i = column_index(cell.get("r"))
            if i >= width:
                continue
            if cell.find(NS + "f") is not None:
                cells[i] = "[原表公式]"
                continue
            value = cell.findtext(NS + "v")
            if cell.get("t") == "s":
                cells[i] = int(value)
            elif cell.get("t") == "inlineStr":
                cells[i] = "".join(e.text or "" for e in cell.iter(NS + "t"))
            elif value is not None:
                cells[i] = value
        if any(cells) or 0 in cells:
            rows.append({"number": number, "cells": cells})
    return rows


def source_rows(file_path, sheets):
    with ZipFile(file_path) as zip_file:
        result = {name: read_rows(zip_file, name, *bounds) for name, bounds in sheets.items()}
        indexes = {value for rows in result.values() for row in rows for value in row["cells"] if isinstance(value, int)}
        strings = {}
        if indexes:
            for index, obj in enumerate(records(zip_file, "xl/sharedStrings.xml", "si")):
                if index in indexes:
                    strings[index] = "".join(e.text or "" for e in obj.iter(NS + "t"))
                    if len(strings) == len(indexes):
                        break
        for rows in result.values():
            for row in rows:
                row["cells"] = [strings[v] if isinstance(v, int) else v for v in row["cells"]]
    return result


if __name__ == "__main__":
    directory = Path(sys.argv[1])
    old = source_rows(directory / "qinghai1.xlsx", {"中选后供应产品清单": (21067, 13)})
    hebei = source_rows(directory / "chengde.xlsx", {
        "十二省（区、市）骨科创伤类医用耗材联盟带量采购中选后供应产品清": (21067, 13),
    })
    new = source_rows(directory / "qinghai-renewal2.xlsx", {
        "产品表": (17785, 28),
        "规格型号表1": (120, 26, (2158, 2159, 2160, 2161)),
        "规格型号表2": (120, 26),
        "规格型号表3": (120, 26),
    })
    json.dump({"henan": old, "hebei": hebei, "renewal": new}, sys.stdout, ensure_ascii=False)
