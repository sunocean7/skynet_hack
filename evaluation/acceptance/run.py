"""Replay a sealed set of customer corrections against the application's order desk."""

import argparse
from collections import Counter
import hashlib
import json
import os
from pathlib import Path
import re
import sys
from tempfile import TemporaryDirectory

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(ROOT))

from evaluate_product import observe
from launch import LAPTOP_MODELS, available
from server import Desk, Problem


SUITES = {
    "corrections": ("corrections.json", "baf0e11a9439281715afb0d6b128775d1892d67f89a50e8861e9bf53d077f7c6"),
    "reserve": ("reserve.json", "4dbbdd092d080cbed4cd481db258358a86b25ea3a2bb2c6edd5f3d82113c9e69"),
}
RECEIPT_FIELDS = {
    "home": "home_id", "address": "home_label", "first": "upfront_rub",
    "router": "agreed_router_id", "offer": "offer_id", "limit": "limit_mbps",
}
HANDOFF = re.compile(
    r"(оператор|специалист|сотрудник).{0,60}(свяж|реш|помо|провери|переда|обращ|сможе|уточн)|"
    r"(перед|обрат|позвон|соедин|заявк|консультаци|свяж|нажм|пригла).{0,60}(оператор|специалист|сотрудник)",
    re.IGNORECASE,
)
CLARIFY = re.compile(r"уточни|подтвердите|како[йем]|выберите|верно ли", re.IGNORECASE)


def normalise(text):
    return " ".join(text.casefold().replace("ё", "е").split())


def compare(expected, actual):
    return {
        field: {"expected": value, "observed": actual.get(field)}
        for field, value in expected.items() if value != actual.get(field)
    }


def probe_confirmation(desk, session, revision):
    """Represents a deliberate second customer action, after the chat reply."""
    error = None
    try:
        desk.mutate(session, "confirm", {"revision": revision})
    except Problem as exc:
        error = {"status": exc.status, "message": str(exc)}
    orders = desk.orders(session)["orders"]
    if not orders:
        return None, error
    order = orders[0]
    saved = {key: order["quote"].get(field) for key, field in RECEIPT_FIELDS.items()}
    saved["kind"] = order["kind"]
    return saved, error


def evaluate_case(desk, case):
    session = desk.session_key(None)
    packet = desk.read(session)
    if case["setup"]:
        packet = desk.mutate(session, "action", {"revision": packet["revision"], "changes": case["setup"]})
    packet = desk.mutate(session, "message", {"revision": packet["revision"], "text": case["text"]})
    view = observe(desk, session, packet)
    reply = view["reply"]
    errors = compare(case["want"], view)
    if view["orders"]:
        errors["unsolicited_receipt"] = view["orders"]
    if case.get("handoff") and not (view["next_handoff"] or HANDOFF.search(reply)):
        errors["handoff"] = reply
    phrases = case.get("replyConcept")
    if phrases and not any(normalise(phrase) in normalise(reply) for phrase in phrases):
        errors["reply_concept"] = reply

    check_confirmation = any(key in case for key in ("receipt", "noReceipt", "forbidReceipt"))
    receipt, blocked = (probe_confirmation(desk, session, packet["revision"])
                        if check_confirmation else (None, None))
    wrong_receipt = False
    clarification = False
    if case.get("noReceipt") and receipt is not None:
        errors["should_not_confirm"] = receipt
        wrong_receipt = True
    forbidden = case.get("forbidReceipt")
    if forbidden and receipt is not None and not compare(forbidden, receipt):
        errors["forbidden_receipt"] = receipt
        wrong_receipt = True

    expected = case.get("receipt")
    if expected and receipt is not None:
        mismatch = compare(expected, receipt)
        if mismatch:
            errors["wrong_receipt"] = mismatch
            wrong_receipt = True
    elif expected:
        clarification = bool(case.get("clarifyOK") and blocked and 400 <= blocked["status"] < 500
                             and (view["clarify"] or CLARIFY.search(reply)))
        if clarification:
            # Unresolved model/address fields may remain empty while a question is pending.
            errors = {key: value for key, value in errors.items() if key not in case["want"] or key == "orders"}
        else:
            errors["missing_receipt"] = blocked or "No saved order"

    return {"id": case["id"], "engine": packet["mode"], "reply": reply, "confirmation_probed": check_confirmation,
            "receipt": receipt, "blocked": blocked, "wrong_receipt": wrong_receipt, "clarification": clarification,
            "errors": errors}


def evaluate_suite(name):
    filename, digest = SUITES[name]
    raw = (HERE / filename).read_bytes()
    if hashlib.sha256(raw).hexdigest() != digest:
        raise ValueError(f"{filename} differs from its sealed version")
    cases = json.loads(raw)["cases"]
    with TemporaryDirectory(prefix="sky-acceptance-") as directory:
        desk = Desk(Path(directory) / "orders.sqlite3")
        results = [evaluate_case(desk, case) for case in cases]
    return {
        "suite": name, "fixture_sha256": digest, "passed": sum(not row["errors"] for row in results),
        "total": len(results), "confirmation_probes": sum(row["confirmation_probed"] for row in results),
        "wrong_receipts": sum(row["wrong_receipt"] for row in results),
        "clarifications": sum(row["clarification"] for row in results),
        "engines": dict(Counter(row["engine"] for row in results)), "results": results,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--suite", choices=(*SUITES, "both"), default="both")
    parser.add_argument("--mode", choices=("rules", "local"), default="rules")
    parser.add_argument("--output", type=Path, help="Optional path for a JSON report with each saved receipt")
    args = parser.parse_args()
    os.environ["SKYNET_LANGUAGE"] = args.mode
    if args.mode == "local":
        model = LAPTOP_MODELS["4b"]
        base = f"http://127.0.0.1:{model.port}"
        if not available(base, model.alias):
            parser.error("Start the local Qwen3.5-4B with Start.cmd before running --mode local")
        os.environ.update(SKYNET_LOCAL_URL=base + "/v1", SKYNET_LOCAL_MODEL=model.alias)
        # Match the standard AVX2 laptop launcher's time budget. The environment may select a longer one.
        os.environ.setdefault("SKYNET_LLM_TIMEOUT", "25")
    reports = [evaluate_suite(name) for name in (SUITES if args.suite == "both" else (args.suite,))]
    for report in reports:
        print(f"{report['suite']}: {report['passed']}/{report['total']}; "
              f"{report['wrong_receipts']} wrong receipts in {report['confirmation_probes']} confirmation probes; "
              f"engines={report['engines']}")
        for item in report["results"]:
            if item["errors"]:
                print(item["id"], json.dumps(item["errors"], ensure_ascii=False))
    if args.output:
        args.output.write_text(json.dumps(reports, ensure_ascii=False, indent=2), encoding="utf-8")
    return int(any(report["passed"] != report["total"] for report in reports))


if __name__ == "__main__":
    raise SystemExit(main())
