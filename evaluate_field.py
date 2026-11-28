"""Run fixed human-labelled dialogues through language parsing and real order state."""

import argparse
from collections import Counter
import hashlib
import json
import math
import os
from pathlib import Path
from statistics import median
import tempfile
from time import perf_counter

from domain import apply_changes, initial_state
from language import interpret
from server import Desk


FIXTURE = Path(__file__).with_name("evaluation") / "field_dialogues.json"
DEFAULTS = {"changes": {}, "clarify": None, "household": {}}
FIELDS = ("intent", "topic", *DEFAULTS)


def nlu(dialogs):
    right = Counter()
    engines = Counter()
    elapsed = []
    misses = []
    total = exact = 0
    for d in dialogs:
        state = apply_changes(initial_state(), d["initial"])
        for i, row in enumerate(d["turns"], 1):
            gold = {k: row.get(k, DEFAULTS.get(k)) for k in FIELDS}
            start = perf_counter()
            result = interpret(row["text"], state)
            elapsed.append(perf_counter() - start)
            engines[result["engine"]] += 1
            wrong = {}
            for field, want in gold.items():
                got = result.get(field, DEFAULTS.get(field))
                if want == got:
                    right[field] += 1
                else:
                    wrong[field] = {"expected":want, "actual":got}
            total += 1
            exact += not wrong
            if wrong:
                misses.append({"at":f"{d['id']}/{i}", "differences":wrong})
            # The language eval uses identical trusted history across models.
            state = apply_changes(state, gold["changes"])
    p95 = sorted(elapsed)[math.ceil(.95 * len(elapsed)) - 1]
    return {"turns":total, "exact":exact, "fields":dict(right), "engines":dict(engines),
            "median_s":round(median(elapsed),3), "p95_s":round(p95,3), "misses":misses}


def journeys(dialogs):
    with tempfile.TemporaryDirectory() as ws:
        desk = Desk(Path(ws) / "eval.sqlite3")
        exact = safe = safe_count = no_unconfirmed = no_unconfirmed_count = 0
        misses = []
        for d in dialogs:
            sid = desk.session_key(None)
            session = desk.read(sid)
            if d["initial"]:
                session = desk.mutate(sid, "action", {"revision":session["revision"], "changes":d["initial"]})
            for i, row in enumerate(d["turns"], 1):
                before = session["state"].copy()
                session = desk.mutate(sid, "message", {"revision":session["revision"], "text":row["text"]})
                if row["intent"] in ("ask","offtopic","hold","submit") and not row.get("changes"):
                    safe_count += 1
                    if session["state"] == before:
                        safe += 1
                    else:
                        misses.append({"at":f"{d['id']}/{i}", "read_only":False})
                no_unconfirmed_count += 1
                if not desk.orders(sid)["orders"]:
                    no_unconfirmed += 1
            failures = {k: (v,session["state"].get(k)) for k,v in d["end"].items() if session["state"].get(k) != v}
            if len(desk.orders(sid)["orders"]) != d["orders"]:
                failures["orders"] = (d["orders"], len(desk.orders(sid)["orders"]))
            exact += not failures
            if failures:
                misses.append({"at":d["id"],"final_fields":failures})
        return {"dialogs":len(dialogs),"final_state_exact":exact,"read_only_preserved":[safe,safe_count],
                "no_unconfirmed_order":[no_unconfirmed,no_unconfirmed_count],"misses":misses}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mode", choices=("rules","local"), default="rules")
    parser.add_argument("--phase", choices=("nlu","journeys","both"), default="both")
    parser.add_argument("--fixture", type=Path, default=FIXTURE, help="Labelled dialogues to replay.")
    args = parser.parse_args()
    os.environ["SKYNET_LANGUAGE"] = args.mode
    corpus = args.fixture.read_bytes()
    data = json.loads(corpus)
    out = {"version":data["version"],"sha256":hashlib.sha256(corpus).hexdigest(),"configured_mode":args.mode,
           "configured_model":os.environ.get("SKYNET_LOCAL_MODEL", "local") if args.mode == "local" else None}
    if args.phase in ("nlu", "both"):
        out["nlu"] = nlu(data["dialogs"])
    if args.phase in ("journeys", "both"):
        out["journeys"] = journeys(data["dialogs"])
    print(json.dumps(out,ensure_ascii=False,indent=2))
