"""Check the published Hubei sample against the XLSX bytes downloaded through its browser links."""

import argparse
from collections import Counter
from decimal import Decimal
from hashlib import sha256
import json
from pathlib import Path
import re
from statistics import median

from bs4 import BeautifulSoup
from openpyxl import load_workbook


def digest(path):
    with path.open("rb") as stream:
        return sha256(stream.read()).hexdigest()


def award_table(path, company_col):
    html = BeautifulSoup(path.read_bytes(), "html.parser")
    rows = next(table.find_all("tr") for table in html.find_all("table") if len(table.find_all("tr")) > 100)
    rows = [[cell.get_text(strip=True) for cell in row.find_all("td", recursive=False)] for row in rows]
    return {row[0]: (row[company_col], row) for row in rows if row and row[1] == "膝关节产品系统"}


def workbook_rows(path, sheet_name, requested_rows):
    workbook = load_workbook(path, read_only=True, data_only=True)
    sheet = workbook[sheet_name]
    data = {}
    for row_number, row in enumerate(sheet.iter_rows(max_row=max(requested_rows), max_col=29, values_only=True), 1):
        if row_number in requested_rows:
            data[row_number] = row
    workbook.close()
    return data


def amount(value):
    return Decimal(str(value))


def verify(evidence, archive):
    result = json.loads((evidence / "published-pairs.json").read_text())
    assert (result["region"], result["round_id"]) == ("湖北省", "GH-HD2024-1")
    group, = result["groups"]
    assert group["service_fee"] == "included" and group["sample_count"] == 11
    editions = {
        "baseline": ("baseline-source.xlsx", "关节系统采购目录表", "show14378.html", 3, 12, 19, 21, 25, 28),
        "award": ("renewal-source.xlsx", "系统表", "show14438.html", 4, 10, 16, 18, 23, 26),
    }
    facts = {}
    for side, (filename, sheet, decision, company_col, part, registration, position, accessory, part_price) in editions.items():
        price_rows = {}
        for pair in group["pairs"]:
            price = pair[side]
            start, end = map(int, re.search(r"J(\d+):J(\d+)", price["source"]["location"]).groups())
            assert end == start + 3
            price_rows[price["subject_key"]] = tuple(range(start, end + 1))
        original = evidence / filename
        official_decision = archive / "national/raw" / decision
        assert {price[side]["source"]["sha256"] for price in group["pairs"]} == {digest(original)}
        assert {price[side]["decision"]["sha256"] for price in group["pairs"]} == {digest(official_decision)}
        rows = workbook_rows(original, sheet, {row for span in price_rows.values() for row in span})
        awards = award_table(official_decision, company_col)
        facts[side] = {}
        for pair in group["pairs"]:
            price = pair[side]
            key = price["subject_key"]
            span = price_rows[key]
            values = [rows[i] for i in span]
            identity = values[0][1:8]
            assert key == identity[0] and identity[2] == "膝关节"
            assert all(row[1:8] == identity and row[8] == "是" and amount(row[9]) == amount(price["amount"]) for row in values)
            parts = Counter((row[part], row[registration], row[position], row[accessory]) for row in values)
            assert all(part_id and cert for part_id, cert, _, _ in parts)
            assert {position for _, _, position, accessory in parts if accessory == "否"} == {"胫骨平台", "胫骨垫片", "股骨髁"}
            assert sum(count for (_, _, position, accessory), count in parts.items() if accessory == "是" and "髌骨" in position) == 1
            assert all(row[part_price] is not None and amount(row[part_price]) > 0 for row in values)
            components = sum(amount(row[part_price]) for row in values)
            decision_no = re.search(r"序号 (\d+)", price["decision"]["location"])[1]
            company, award = awards[decision_no]
            assert company == identity[6]
            if side == "baseline":
                assert all(row[27] == "是" and amount(row[11]) == amount(values[0][11]) for row in values)
                assert amount(price["amount"]) == components + amount(values[0][11])
            else:
                assert all(row[25] == "招标范围内-投标-中标" for row in values)
                assert amount(price["amount"]) == components == amount(award[6])
            facts[side][key] = (identity, parts)
        print(f"{side} {sheet}: {len(price_rows)} systems x 4 rows, SHA-256 {digest(original)}")

    assert facts["baseline"] == facts["award"]
    reductions = []
    for pair in group["pairs"]:
        b = amount(pair["baseline"]["amount"])
        a = amount(pair["award"]["amount"])
        reduction = 100 * (b - a) / b
        reductions.append(reduction)
        assert round(reduction, 4) == amount(pair["reduction_pct"])
        print(f'{pair["award"]["subject_key"]} {b} -> {a}, {reduction:.4f}%')
    stats = {name: round(value, 4) for name, value in
             (("median_pct", median(reductions)), ("min_pct", min(reductions)), ("max_pct", max(reductions)))}
    assert stats == {key: amount(value) for key, value in group["statistics"].items()}
    print(f"statistics {stats}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("evidence", type=Path)
    parser.add_argument("archive", type=Path)
    cli = parser.parse_args()
    verify(cli.evidence, cli.archive)
