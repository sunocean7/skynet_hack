"""Replay separately labelled support questions; score evidence and the answer independently."""

import argparse
from collections import Counter
import hashlib
import json
import os
from pathlib import Path
from statistics import median
from time import perf_counter

from domain import initial_state, view
from grounding import grounded_reply
from knowledge import answer_question


FIXTURE = Path(__file__).with_name("evaluation") / "support_questions.json"


def evaluate(method, fixture=FIXTURE):
    os.environ["SKYNET_LANGUAGE"] = method
    corpus = fixture.read_bytes()
    scores = Counter()
    engines = Counter()
    failures = []
    elapsed = []
    state = initial_state()
    snapshot = view(state)
    for i, q in enumerate(json.loads(corpus)["questions"], 1):
        started = perf_counter()
        cited = answer_question(q["text"], state, snapshot)
        audit = {}
        reply = grounded_reply(q["text"], state, snapshot, cited, selection_audit=audit)
        if not q["document"]:
            scores["unsupported"] += 1
            scores["abstained"] += reply is None
            if reply is not None:
                failures.append({"at":i, "unexpected_topic":reply["topic"]})
            continue
        elapsed.append(perf_counter() - started)
        scores["supported"] += 1
        trace = (reply or {}).get("trace", {})
        engines[trace.get("mode", "no-answer")] += 1
        doc_ok = q["document"] in trace.get("passage_ids", [])
        useful = any(phrase.casefold() in (reply or {}).get("text", "").casefold() for phrase in q["phrases"])
        before_text = audit.get("before_text", (reply or {}).get("text", ""))
        before_ids = audit.get("before_ids", trace.get("passage_ids", []))
        before_useful = (q["document"] in before_ids
                         and any(phrase.casefold() in before_text.casefold() for phrase in q["phrases"]))
        scores["useful_before_attribute_check"] += before_useful
        scores["selection_adjusted"] += trace.get("selection") == "evidence-adjusted"
        scores["right_document"] += doc_ok
        scores["supported_useful_answer"] += doc_ok and useful
        if not (doc_ok and useful):
            failures.append({"at":i, "document":doc_ok, "answers_question":useful})
    return {"sha256":hashlib.sha256(corpus).hexdigest(), "scores":dict(scores), "engines":dict(engines),
            "supported_median_s":round(median(elapsed),3), "failures":failures}


if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("--mode", choices=["rules","local"], default="rules")
    args.add_argument("--fixture", type=Path, default=FIXTURE)
    options = args.parse_args()
    print(json.dumps(evaluate(options.mode, options.fixture), ensure_ascii=False, indent=2))
