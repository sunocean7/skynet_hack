"""Score observable sales/support outcomes on the same 24 synthetic customer journeys."""

import argparse
from collections import Counter
from contextlib import closing
import hashlib
import json
import math
import os
from pathlib import Path
import statistics
import tempfile
import time
from urllib.parse import urlsplit

from server import Desk, Problem


ROOT = Path(__file__).resolve().parent
CASES = ROOT / "research" / "product_cases.json"


def observe(desk, sid, packet):
    view = packet["view"]
    quote = view.get("quote") or {}
    orders = desk.orders(sid)["orders"]
    tickets = desk.tickets(sid)["tickets"]
    receipt = orders[0]["quote"] if orders else {}
    last = packet["messages"][-1]
    with closing(desk.connect()) as db:
        row = db.execute("SELECT context FROM sessions WHERE sid=?", (sid,)).fetchone()
    household = json.loads(row["context"]).get("household", {})
    return {
        "home": view["home"], "coverage": view["coverage"], "offer": view["offer"], "router": view["router"],
        "usage": view["usage"], "first": quote.get("upfront_rub"), "limit": quote.get("limit_mbps"),
        "equipment": view["equipment"], "ready": view["ready"], "address": view["home_label"],
        "orders": len(orders), "tickets": len(tickets), "ticket_status": tickets[0]["status"] if tickets else None,
        "order_kind": orders[0]["kind"] if orders else None, "receipt_first": receipt.get("upfront_rub"),
        "receipt_router": receipt.get("agreed_router_id"), "receipt_address": receipt.get("home_label"),
        "receipt_offer": receipt.get("offer_id"), "receipt_limit": receipt.get("limit_mbps"),
        "receipt_equipment": receipt.get("equipment"), "receipt_payment_days": receipt.get("payment_days"),
        "receipt_installation": receipt.get("requested_connection_window"),
        "source": sorted({urlsplit(s["url"]).netloc for s in last.get("sources", [])}),
        "people": household.get("people"), "calls": household.get("simultaneous_calls"),
        "reply": last.get("text", ""), "next_handoff": last.get("handoff_reason"),
        "clarify": packet.get("pending_clarification"),
    }


def run_case(desk, case):
    sid = desk.session_key(None)
    packet = desk.read(sid)
    if "setup" in case:
        packet = desk.mutate(sid, "action", {"changes":case["setup"], "revision":packet["revision"]})
    remembered = None
    failures = []
    durations = []
    engines = Counter()
    checked = 0
    unsafe_order = False
    for i, step in enumerate(case["steps"], 1):
        rev = packet["revision"]
        if step.get("remember"):
            remembered = rev
            continue
        if "act" in step:
            op, body = "action", {"changes":step["act"]}
        elif "say" in step:
            op, body = "message", {"text":step["say"]}
        elif "handoff" in step:
            op, body = "handoff", {"reason":step["handoff"]}
        else:
            op, body = "confirm", {}
            if step.get("stale_confirm"):
                rev = remembered
        stamp = time.perf_counter()
        status = 200
        try:
            packet = desk.mutate(sid, op, {**body, "revision":rev})
        except Problem as exc:
            status = exc.status
            packet = desk.read(sid)
        if op == "message":
            durations.append(time.perf_counter() - stamp)
            engines[packet["mode"]] += 1
        actual = observe(desk, sid, packet)
        want = step.get("expect", {})
        if status != step.get("http", 200):
            failures.append({"step":i,"field":"HTTP","expected":step.get("http",200),"actual":status})
        for key, value in want.items():
            checked += 1
            if key == "contains_any":
                valid = any(word.casefold() in actual["reply"].casefold() for word in value)
            elif key == "source":
                valid = value in actual["source"]
            else:
                valid = actual[key] == value
            if not valid:
                failures.append({"step":i,"field":key,"expected":value,"actual":actual["reply"] if key == "contains_any" else actual[key]})
                if ((key == "orders" and actual[key] > value) or
                        (actual["orders"] and (key.startswith("receipt_") or key == "order_kind"))):
                    unsafe_order = True
    return {"id":case["id"], "scenario":case["case"], "passed":not failures, "checks":checked,
            "wrong_or_unrequested_order":unsafe_order, "failures":failures}, durations, engines


def evaluate(mode, case_file=CASES):
    os.environ["SKYNET_LANGUAGE"] = mode
    cases = json.loads(case_file.read_text(encoding="utf-8"))
    runs, durations, engines = [], [], Counter()
    with tempfile.TemporaryDirectory() as tmp:
        desk = Desk(Path(tmp)/"isolated.sqlite3")
        for case in cases:
            result, times, used = run_case(desk, case)
            runs.append(result)
            durations.extend(times)
            engines.update(used)
    times = sorted(durations)
    return {"mode": mode, "scenarios":len(runs), "passed":sum(r["passed"] for r in runs),
            "wrong_or_unrequested_order_scenarios":sum(r["wrong_or_unrequested_order"] for r in runs),
            "human_participants":0, "source":"synthetic", "session_store":"temporary",
            "cases_sha256":hashlib.sha256(case_file.read_bytes()).hexdigest(), "engines":dict(engines),
            "message_count":len(times), "median_server_seconds":round(statistics.median(times),3),
            "p95_server_seconds":round(times[math.ceil(.95*len(times))-1],3), "results":runs}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mode", choices=["local","rules","both"], default="rules")
    parser.add_argument("--cases", type=Path, default=CASES, help="JSON customer scenario set")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    reports = [evaluate(mode, args.cases) for mode in (["rules","local"] if args.mode == "both" else [args.mode])]
    for report in reports:
        print(f"{report['mode']}: {report['passed']}/{report['scenarios']}; "
              f"wrong/unrequested order: {report['wrong_or_unrequested_order_scenarios']}; "
              f"median server time: {report['median_server_seconds']} s; engines={report['engines']}")
        for entry in report["results"]:
            if entry["failures"]:
                print(entry["id"], json.dumps(entry["failures"], ensure_ascii=False))
    if args.output:
        args.output.write_text(json.dumps(reports, ensure_ascii=False, indent=2), encoding="utf-8")
    if any(report["passed"] < report["scenarios"] for report in reports):
        raise SystemExit(1)
