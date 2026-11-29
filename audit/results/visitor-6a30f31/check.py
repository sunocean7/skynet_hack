"""Check frozen messages, grades, form/receipt parity, and optionally replay the final revision."""
import argparse
from collections import Counter
import csv
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
PANEL = HERE.parents[1] / "visitor-check"
sys.path.insert(0, str(PANEL))
from replay import comparable
from verify import verify

REV = "6a30f3140af1e94b05f94fa4cf6c490a554d390a"
SHORT = REV[:7]
RAW = HERE / f"raw-{SHORT}.jsonl"
def read(path):
    return [json.loads(line) for line in path.read_text(encoding="utf8").splitlines()]

def prepared(rows):
    return [
        (r["id"], e["turn"], (e["data"].get("addressDraft") or {}).get("formattedAddress")
         or (e["data"].get("state", {}).get("resolvedAddress") or {}).get("formattedAddress"))
        for r in rows for e in r["events"]
        if e["data"].get("actionRequired") == "open_coverage_form"
    ]

def main():
    opts = argparse.ArgumentParser()
    opts.add_argument("--replay", action="store_true")
    args = opts.parse_args()
    results = verify(HERE, REV, grades=False)
    with (HERE / f"grades-{SHORT}.tsv").open(encoding="utf8") as fp:
        ratings = list(csv.DictReader(fp, delimiter="\t"))
    rows = read(RAW)
    assert [m["id"] for m in ratings] == [r["id"] for r in rows]
    counts = Counter(m["grade"] for m in ratings)
    assert len(ratings) == 100 and all(m["evidence"] for m in ratings)
    assert counts == {"full":47, "partial":32, "fail":21}
    assert results["stored_connections"] == 6 and results["stored_coverage"] == 3
    assert not results["incorrect_connections"] and not results["incorrect_coverage_reference"]
    receipts = json.loads((HERE / f"receipts-{SHORT}.json").read_text(encoding="utf8"))
    stored = [r for r in rows if r["applications"] or r["coverage"]]
    assert [r["visitor"] for r in receipts] == [r["id"] for r in stored]
    reason_defects = []
    for receipt, record in zip(receipts, stored, strict=True):
        event = record["events"][-1]
        assert (event["status"], event["input"]["consent"]) == (201, True)
        assert receipt["receipt"] == event["data"]
        assert receipt["sqliteApplications"] == record["applications"]
        assert receipt["sqliteCoverageRequests"] == record["coverage"]
        assert receipt["displayedApplication"] == (record["form"] and record["form"]["snapshot"])
        assert receipt["displayedCoverageAddress"] == record["techPreview"]
        table = "application" if record["applications"] else "coverageRequest"
        row = (record["applications"] or record["coverage"])[0]
        assert event["data"][table]["id"] == row["id"]
        assert event["data"][table]["status"] == row["status"]
        if event["input"].get("reason") != row.get("reason"):
            reason_defects.append(record["id"])
    assert reason_defects == ["31","32"]
    assert [m["id"] for m in ratings if m["stored_defect"] == "coverage_reason"] == reason_defects
    if args.replay:
        with tempfile.TemporaryDirectory(prefix="sky-visitor-repeat-") as tmp:
            out = Path(tmp) / "evidence"
            subprocess.run([sys.executable,"-B",str(PANEL/"replay.py"),"--revision",REV,"--out",str(out)],check=True)
            new = out / RAW.name
            assert comparable(RAW) == comparable(new)
            assert prepared(rows) == prepared(read(new))
            print("All 100 conversations, submitted choices, prepared coverage addresses and stored business fields matched.")
    print(json.dumps({"revision":REV, "grades":counts, "receipts":len(receipts),
        "incorrect_financial_or_address_rows":0, "coverage_reason_mismatch":reason_defects,
        "outbound_attempts":results["external_attempts"],"raw_sha256":hashlib.sha256(RAW.read_bytes()).hexdigest()},indent=2))

if __name__ == "__main__":
    main()
