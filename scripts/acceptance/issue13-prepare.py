import json
import sys
from collections import Counter
from decimal import Decimal, InvalidOperation
from pathlib import Path

import openpyxl

originals = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(".orth-data/originals")
output = Path(sys.argv[2]) if len(sys.argv) > 2 else Path(".orth-data/evidence/prepare-comparison.json")


def workbook(name):
    return openpyxl.load_workbook(originals / name, read_only=True, data_only=True)


def priced_value(value):
    if value is None:
        return None
    try:
        return Decimal(str(value).strip())
    except InvalidOperation:
        return str(value).strip()


with_prepare = workbook("beijing-prepare.xlsx")
with_systems = workbook("beijing-systems.xlsx")
with_parts = workbook("beijing-components.xlsx")
try:
    early_sheet = with_prepare["脊柱系统目录"]
    early = {}
    for number, row in enumerate(early_sheet.iter_rows(min_row=2, values_only=True), 2):
        if row[1] and row[13]:
            early.setdefault((row[1], row[13]), []).append((number, row[8], row[10], row[29], row[30]))
    systems = {
        row[0]: (number, row[7], row[8])
        for number, row in enumerate(with_systems.active.iter_rows(min_row=2, values_only=True), 2) if row[0]
    }
    counts = Counter()
    changes = []
    checked_quote = set()
    final_keys = set()
    for number, row in enumerate(with_parts.active.iter_rows(min_row=2, values_only=True), 2):
        key = row[1], row[10]
        final_keys.add(key)
        counts["final_rows"] += 1
        original = early.get(key, [])
        if not original:
            counts["absent_from_prepare"] += 1
            changes.append({"beijing_final_row": number, "system": key[0], "component": key[1], "kind": "new_key"})
            continue
        counts["matched_system_and_component"] += 1
        if len(original) > 1:
            counts["repeated_prepare_key"] += 1
        for first_number, amount, fee, status, component_amount in original:
            different = {}
            if priced_value(row[12]) != priced_value(component_amount):
                counts["component_amount_changed"] += 1
                different["component"] = {"prepare_AE": [first_number, component_amount], "final_M": [number, row[12]]}
            elif isinstance(component_amount, str) and isinstance(row[12], (int, float)):
                counts["numeric_format_only"] += 1
            if row[28] != status:
                counts["component_status_changed"] += 1
                different["status"] = {"prepare_AD": [first_number, status], "final_AC": [number, row[28]]}
            group = row[1], priced_value(amount), priced_value(fee)
            if group not in checked_quote:
                checked_quote.add(group)
                system_row, included, excluded = systems[row[1]]
                if all(isinstance(value, Decimal) for value in group[1:]):
                    # In the sampled preparation layout I is the system's gross amount and K is its service fee.
                    if priced_value(included) != group[1] or priced_value(excluded) != group[1] - group[2]:
                        counts["system_quote_difference"] += 1
                        different["system_quote"] = {"prepare_I_K": [first_number, amount, fee], "final_H_I": [system_row, included, excluded]}
            if different:
                changes.append({"system": key[0], "component": key[1], **different})
    for system, component in sorted(early.keys() - final_keys):
        counts["prepare_only_key"] += 1
        changes.append({"system": system, "component": component, "kind": "prepare_only",
                        "prepare_rows": [row[0] for row in early[(system, component)]]})
    spec = with_prepare["部件规格型号"]
    report = {"counts": dict(counts), "prepare_keys": len(early), "changes": changes,
              "specification_sheet": {"range": spec.calculate_dimension(),
                                      "header": next(spec.iter_rows(values_only=True))}}
    output.write_text(
        json.dumps(report, ensure_ascii=False, indent=2, default=str), encoding="utf8")
finally:
    with_prepare.close()
    with_systems.close()
    with_parts.close()
