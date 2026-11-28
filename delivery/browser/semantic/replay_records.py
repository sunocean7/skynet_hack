"""Compare per-question routing on an open regression corpus and verify its original blind report."""
import hashlib
import json
from pathlib import Path


EVALUATION = Path(__file__).resolve().parents[3] / "evaluation"
HISTORICAL_SHA256 = "cf93e18b862ee633b836b64d392594c0ab25593cb23c4b56fde465132f09c44f"
QUESTIONS_SHA256 = "1f5fc03d7a79962a0f78f51efe277f06b6644ae816b678416ca061491292da42"


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def digest(value):
    canonical = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def score(questions, predictions, variant):
    return sum(q["document"] == p[variant] for q, p in zip(questions, predictions, strict=True))


def records():
    questions = read(EVALUATION / "semantic_questions.json")["questions"]
    historical = read(EVALUATION / "semantic_holdout_results.json")
    expected = read(EVALUATION / "semantic_replay_results.json")["predictions"]
    if digest(questions) != QUESTIONS_SHA256 or digest(historical) != HISTORICAL_SHA256:
        raise ValueError("The original questions, gold labels or historical blind report have changed.")
    ids = [row["id"] for row in questions]
    for rows in (historical["predictions"], expected):
        if ids != [row["id"] for row in rows]:
            raise ValueError("The results do not cover each question in corpus order.")
    for variant, result in historical["variants"].items():
        if score(questions, historical["predictions"], variant) != result["correct"]:
            raise ValueError(f"Inconsistent historical score for {variant}.")
    return questions, historical, expected


def verify_replay(questions, predictions, historical, expected):
    for variant in ("baseline", "candidate"):
        current = score(questions, predictions, variant)
        original = historical["variants"][variant]["correct"]
        print(f"{variant}: current {current}/{len(questions)}, historical blind {original}/{len(questions)}")
    differences = [f"{row['id']}: got {row}, expected {reference}"
                   for row, reference in zip(predictions, expected, strict=True) if row != reference]
    if differences:
        raise ValueError("Current replay differs:\n" + "\n".join(differences))
    print("All article identifiers and abstentions match the recorded current replay.")
