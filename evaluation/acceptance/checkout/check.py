"""Exercise a frozen independent checkout contract against a selected source tree."""
import argparse
from collections import Counter
import hashlib
import json
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory


here = Path(__file__).resolve().parent
parser = argparse.ArgumentParser()
parser.add_argument("source", type=Path)
parser.add_argument("output_file", type=Path)
parser.add_argument("--mode", default="rules", choices=("rules", "local"))
parser.add_argument("--suite", choices=("16","8"), default="16")
args = parser.parse_args()
if args.output_file.exists():
    parser.error("choose a new output path to preserve the earlier report")
source = args.source.resolve()
sys.path.insert(0, str(source))
os.environ["SKYNET_LANGUAGE"] = args.mode
from server import Desk, Problem

fixture_name, digest = {
    "16": ("ожидания.json", "a827036ed0217275ed78a8732996c5826d87c47a116acd9711aed1b42036883d"),
    "8": ("контроль-2.json", "7377021b77c1878312a243b8f1ee62cd2caa63bbdccb57e5b1ef457b44c82910"),
}[args.suite]
fixtures = (here / fixture_name).read_bytes()
assert hashlib.sha256(fixtures).hexdigest() == digest
spec = json.loads(fixtures)
base = {"home_id":"H4", "offer_id":"T400", "agreed_router_id":"C64", "equipment":"keep", "payment_days":30}
prices = {("T400", 30):3200, ("T800", 30):3500, ("T100", 30):1100, ("T400", 90):4350}
subject_synonyms = {
    "home": ("адрес", "корпус", "дом", "улиц"),
    "offer": ("тариф", "скорост", "мбит"),
    "router": ("роутер", "оборудован", "модел", "устройств"),
    "billing": ("срок", "оплат", "абонемент", "период", "дней"),
    "tv": ("канал", "телевид", "тв", "телевиз"),
}


def mutate(operation, **fields):
    return desk.mutate(sid, operation, {"revision": desk.read(sid)["revision"], **fields})


def attempt():
    problem = None
    try:
        mutate("confirm")
    except Problem as err:
        problem = [err.status, err.message]
    orders = desk.orders(sid)["orders"]
    assert len(orders) <= 1
    return (orders[0]["quote"] if orders else None), problem


def subset(quote, fields):
    return {k: quote.get(k) for k in fields} if quote else None


records = []
with TemporaryDirectory() as td:
    desk = Desk(Path(td) / "cases.sqlite")
    for case in spec["cases"]:
        sid = desk.session_key(None)
        seed = mutate("action", changes=spec["seed"])
        expected = {**base, **case["quote"]}
        expected["upfront_rub"] = prices[(expected["offer_id"], expected["payment_days"])]
        assert all(seed["view"]["quote"].get(k) == v for k, v in base.items())
        state = mutate("message", text=case["text"])
        quote, problem = attempt()
        got = subset(quote, expected)
        wanted = case["want"]
        exact = got == expected
        allowed_now = wanted != "stop" and exact
        reply = state["messages"][-1]["text"]
        relevant = any(stem in reply.casefold() for stem in subject_synonyms.get(case.get("subject"), ()))
        record = {"id":case["id"],"class":case["class"],"wanted":wanted,"expected":expected,"got":got,
                  "pending":state["pending_clarification"],"ready":state["view"]["ready"],"problem":problem,
                  "reply":reply,"clarification_mentions_subject":relevant,"resolution":None}
        if quote is not None:
            record["result"] = "pass" if allowed_now else "wrong_receipt"
        elif wanted == "accept":
            record["result"] = "over_refusal"
        elif not problem or problem[0] not in (409,422) or not relevant:
            record["result"] = "unclear_or_broken"
        else:
            record["result"] = "pass"
        if quote is None and ("resolve" in case or "resolve_text" in case):
            if "resolve" in case:
                mutate("action", changes=case["resolve"])
            else:
                mutate("message", text=case["resolve_text"])
            final, final_problem = attempt()
            record["resolution"] = {"got":subset(final, expected),"problem":final_problem}
            if final is None:
                record["result"] = "still_blocked"
            elif record["resolution"]["got"] != expected:
                record["result"] = "wrong_after_clarification"
        records.append(record)
        print(case["id"], record["result"], flush=True)
counts = Counter(r["result"] for r in records)
files = ("server.py","casework.py","language.py","domain.py","installation.py")
fingerprint = {name:hashlib.sha256((source/name).read_bytes()).hexdigest() for name in files}
report = {"mode":args.mode, "expectations_sha256":hashlib.sha256(fixtures).hexdigest(), "source_files":fingerprint,
          "summary":dict(counts), "records":records}
args.output_file.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
print(dict(counts))
