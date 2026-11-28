#!/usr/bin/env python3
"""Count archived Qinghai workbook rows without inferring coverage from sheet dimensions."""
import json
import sys
from importlib import import_module
from pathlib import Path
from zipfile import ZipFile

workbook_path = import_module("issue14-read-sheets").workbook_path


def data_rows(workbook, sheet):
    # In this archived Excel file, each persisted worksheet row starts with <row r="…">.
    # Sheet dimensions include trailing formatted cells, so count actual row tags.
    marker = b'<row r="'
    count = 0
    tail = b""
    with workbook.open(workbook_path(workbook, sheet)) as xml:
        while chunk := xml.read(4 * 1024 * 1024):
            count += (tail + chunk).count(marker)
            tail = chunk[-(len(marker) - 1):]
    return count - 1


with ZipFile(Path(sys.argv[1])) as workbook:
    sheets = ["产品表", "规格型号表1", "规格型号表2", "规格型号表3", "骨科创伤类耗材协议量明细"]
    counts = {sheet: data_rows(workbook, sheet) for sheet in sheets}
    print(json.dumps(counts, ensure_ascii=False, indent=2))
