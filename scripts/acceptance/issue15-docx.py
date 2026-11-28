"""Read logical table rows without depending on Word's page layout."""
import json
import sys
from xml.etree import ElementTree
from zipfile import ZipFile

NS = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
tables = {}
for path in sys.argv[1:]:
    with ZipFile(path) as doc:
        root = ElementTree.fromstring(doc.read("word/document.xml"))
    tables[path] = [
        {"number": number, "cells": [
            "".join(node.text or "" for node in cell.findall(".//w:t", NS)).strip()
            for cell in row.findall("w:tc", NS)
        ]}
        for number, row in enumerate(root.findall("w:body/w:tbl/w:tr", NS), 1)
    ]
json.dump(tables, sys.stdout, ensure_ascii=False)
