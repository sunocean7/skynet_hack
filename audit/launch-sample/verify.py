"""Check the seal, receipts and tally from a saved launch-sample recording."""
import argparse
import csv
import hashlib
import json
import zipfile
from collections import Counter
from pathlib import Path

HERE = Path(__file__).resolve().parent


def sha(data):
    return hashlib.sha256(data).hexdigest()


def verify(folder, evidence, expected_seal, rating_file=None):
    material = (folder / "seal.json").read_bytes()
    assert sha(material) == expected_seal, "wrong seal"
    seal = json.loads(material)
    for name, digest in seal["freeze"].items():
        assert sha((folder / name).read_bytes()) == digest, name
    cases = [json.loads(s) for s in (folder / "cases.jsonl").read_text(encoding="utf8").splitlines()]
    with (rating_file or folder / "ratings.tsv").open(encoding="utf8", newline="") as f:
        ratings = list(csv.DictReader(f, delimiter="\t"))
    ids = [b["id"] for b in cases]
    assert len(set(ids)) == len(cases) == seal["scenarios"] == 100
    assert [r["id"] for r in ratings] == ids
    assert sum(len(b["turns"]) for b in cases) == seal["turns"]
    assert Counter(b["category"] for b in cases) == seal["categories"]
    assert all(r["grade"] in ("A", "P", "F") and r["expensive"] in ("0", "1") for r in ratings)

    if evidence.is_dir():
        load = lambda name: json.loads((evidence / name).read_bytes())
        archive = None
    else:
        archive = zipfile.ZipFile(evidence)
        assert archive.testzip() is None
        assert set(archive.namelist()) == {"run.json", *(key+".json" for key in ids)}
        load = lambda name: json.loads(archive.read(name))

    try:
        run = load("run.json")
        assert run["sealSha256"] == expected_seal
        assert run["adapterSha256"] == seal["freeze"]["../acceptance/run.mjs"]
        assert run["provider"] == "offline" and run["externalAttempts"] == 0
        assert len(run["sessions"]) == 100
        metrics = Counter()
        kinds = Counter()
        differing = []
        for buyer in cases:
            row = load(buyer["id"] + ".json")
            assert row["revision"] == run["revision"] and row["seal"] == expected_seal
            assert row["adapterSha256"] == run["adapterSha256"]
            kinds.update(turn["kind"] for turn in buyer["turns"])
            metrics["events"] += len(row["events"])
            for field, key in [("applications", "application"), ("coverage", "coverageRequest")]:
                receipts = row[field]
                metrics[field] += len(receipts)
                assert len(receipts) <= 1, buyer["id"] + " duplicate"
                for receipt in receipts:
                    assert receipt["customer_phone"] == "+70000000" + buyer["id"][1:]
                    assert receipt["customer_name"] == "Покупатель Тестовый"
                    submissions = [e for e in row["events"] if e.get("status") == 201 and e.get("data",{}).get(key,{}).get("id")==receipt["id"]]
                    assert len(submissions) == 1 and submissions[0]["input"]["consent"] is True
                    if field == "applications":
                        snap = json.loads(receipt["snapshot_json"])
                        assert receipt["total_payment_rub"] == snap["totalDueNowRub"]
                        forms = [c for e in row["events"] for c in e.get("data",{}).get("cards",[]) if c["type"]=="application_summary" and c.get("quoteVersion")==submissions[0]["input"]["quoteVersion"]]
                        assert forms and forms[-1]["snapshot"] == snap
                        expected = next(t["choice"] for t in reversed(buyer["turns"]) if t.get("choice"))
                        chosen_cudy = any(i["id"]=="cudy-wr3000" for i in snap["equipment"])
                        paid = (snap["tariff"]["id"], snap["tariff"]["periodDays"], chosen_cudy, snap["router"]["ontMode"])
                        wanted = (expected["tariffId"], expected["periodDays"], expected["router"]=="buy", expected["ontMode"])
                        if paid != wanted:
                            differing.append(buyer["id"])
            for event in row["events"]:
                if event["kind"] == "repeat":
                    if event.get("status") == 200:
                        assert event["data"]["created"] is False
                        old = next(iter(row["applications"] or row["coverage"]))
                        assert any(x.get("id")==old["id"] for x in event["data"].values() if isinstance(x,dict))
                        metrics["same_repeat"] += 1
                    else:
                        assert "note" in event and "status" not in event
                        metrics["skipped_repeat"] += 1
        return {"revision":run["revision"],"scenarioTurns":seal["turns"],"kinds":dict(kinds),
                "grades":dict(Counter(r["grade"] for r in ratings)),
                "expensive":[r["id"] for r in ratings if r["expensive"]=="1"],
                "paidChoiceDiffersInReceipt":differing,"counts":dict(metrics),"externalAttempts":run["externalAttempts"]}
    finally:
        if archive is not None:
            archive.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("evidence", type=Path)
    parser.add_argument("--seal", required=True)
    parser.add_argument("--ratings", type=Path)
    args = parser.parse_args()
    print(json.dumps(verify(HERE, args.evidence, args.seal, args.ratings), ensure_ascii=False, indent=2))
