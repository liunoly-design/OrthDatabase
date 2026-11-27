"""Convert the independently re-extracted prototype sample to the Worker manifest."""
import collections
import hashlib
import json
import sys
from pathlib import Path

from bs4 import BeautifulSoup

extracted, reference, originals, output = map(Path, sys.argv[1:])
manifest = json.loads((reference / "manifest.json").read_text())
raw = (extracted / "sample-data.js").read_text().strip()
sample = json.loads(raw.removeprefix("window.CollectionSampleRows = ").removesuffix(";"))
assert set(sample) == {"nhsa", "nhsa27", "nmpa", "national"}
files = {}
rows = []
for group, entries in sample.items():
    stats = manifest["stats"][group]
    assert len(entries) == len({entry["id"] for entry in entries}) == stats["count"] == 1000
    assert collections.Counter(entry["source"] for entry in entries) == stats["sources"]
    assert collections.Counter(entry["category"] for entry in entries) == stats["facets"]
    assert sum("天津正天" in entry["company"] for entry in entries) == stats["company"]
    for entry in entries:
        origin = manifest["sources"][entry["source"]]
        detail = entry["source"] == "nmpa-pair"
        key = entry["source"] + ("-" + entry["key"] if detail else "")
        file = next(f for f in origin["files"] if not detail or entry["key"] in f["file"])
        files.setdefault(key, {
            "key": key, "name": file["file"], "sha256": file["sha256"], "version": origin["version"],
            "url": entry["evidence"] if detail else origin["url"], "notice": origin["notice"],
            "advertisedMd5": origin["advertisedMd5"],
        })
        fields = list(entry["fields"])
        if detail:
            doc = BeautifulSoup((originals / file["file"]).read_bytes(), "html.parser")
            label = doc.find("a", string=lambda text: text and "公开的版本号" in text)
            version_cell = label.find_parent("th").find_next_sibling("td")
            version = version_cell.get_text(strip=True)
            assert version.isdecimal()
            fields.append(["版本号", version])
        raw_fields = dict(fields)
        version = (raw_fields.get("versionNumber") or raw_fields.get("版本号") or raw_fields.get("版本")
                   or origin["version"])
        rows.append(dict(source=key, group=group, code=entry["key"], name=entry["name"], company=entry["company"],
                         category=entry["category"], fields=fields, location=entry["loc"], version=version))
        if detail:
            rows.append(dict(source=key, group="manufacturer", code=entry["key"], company=entry["company"],
                             fields=fields,
                             location=entry["loc"], version=version))
assert sum(bool(entry["amount"]) for entry in sample["national"]) == 902
policy_sources = json.loads((originals / "policy-manifest.json").read_text())
for key, policy in policy_sources.items():
    name = policy["rawFile"].replace(".html.raw", ".html")
    files["policy-" + key] = dict(key="policy-" + key, name=name, sha256=policy["sha256"],
                                  version="2024 年官网公告归档", url=policy["source"])
    rows.append(dict(source="policy-" + key, group="file", code="", location="留档整份政策原件",
                     fields=[["文件标题", policy["title"]]], name=policy["title"]))
for file in files.values():
    with (originals / file["name"]).open("rb") as stream:
        assert hashlib.file_digest(stream, "sha256").hexdigest() == file["sha256"], file["name"]
output.write_text(json.dumps({"files": list(files.values()), "rows": rows}, ensure_ascii=False))
print(json.dumps({"manifest": str(output), "sample": manifest["stats"], "additional": {"manufacturer": 2, "file": 3}},
                 ensure_ascii=False, indent=2))
