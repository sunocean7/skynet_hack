"""Replay frozen technical-help routing; optionally refit a head on its separate training set."""
import argparse
import hashlib
import json
from pathlib import Path
import sys

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

from package_assets import verified_asset
from replay_records import read, records, verify_replay

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
sys.path.insert(0, str(ROOT))
import grounding


class Encoder:
    def __init__(self, cache):
        cache.mkdir(parents=True, exist_ok=True)
        options = ort.SessionOptions()
        options.intra_op_num_threads = 2
        options.inter_op_num_threads = 1
        self.session = ort.InferenceSession(str(verified_asset(cache, "encoder.onnx")), options,
                                            providers=["CPUExecutionProvider"])
        self.tokenizer = Tokenizer.from_file(str(verified_asset(cache, "tokenizer.json")))
        self.tokenizer.enable_truncation(max_length=64)

    def vector(self, text):
        ids = np.array([self.tokenizer.encode(text).ids], dtype=np.int64)
        features = {"input_ids": ids, "attention_mask": np.ones_like(ids), "token_type_ids": np.zeros_like(ids)}
        vector = self.session.run(["last_hidden_state"], features)[0][0, 0]
        return vector / np.linalg.norm(vector)


def train(encoder):
    from sklearn.svm import LinearSVC
    groups = read(HERE / "training.json")
    for label, sentences in read(HERE / "training_passages.json").items():
        groups[label].extend(sentences)
    for row in read(ROOT / "evaluation/support_questions.json")["questions"]:
        groups[row["document"] or "NONE"].append(row["text"])
    vectors, labels = [], []
    for label, samples in groups.items():
        for text in samples:
            vectors.append(encoder.vector(text))
            labels.append(label)
    classifier = LinearSVC(class_weight="balanced", C=2.0, random_state=0).fit(np.vstack(vectors), labels)
    return {"classes": classifier.classes_.tolist(), "coef": classifier.coef_.tolist(),
            "intercept": classifier.intercept_.tolist(), "minimum": -0.1, "margin": 0.45}


def search(text, encoder, head):
    if not grounding.question_only(text):
        return None, None
    exact = grounding.retrieve(text)
    if exact:
        return exact[0]["id"], exact[0]["id"]
    scores = np.array(head["coef"]) @ encoder.vector(text) + np.array(head["intercept"])
    top, second = np.argsort(scores)[-2:][::-1]
    label = head["classes"][top]
    if label == "NONE" or scores[top] < head["minimum"] or scores[top] - scores[second] < head["margin"]:
        return None, None
    return None, label


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--train-head", type=Path, help="write a separately fitted classifier to this path")
    cli.add_argument("--cache", type=Path, default=ROOT / ".runtime/semantic-assets")
    args = cli.parse_args()
    encoder = Encoder(args.cache)
    head = read(HERE / "head.json")
    if args.train_head:
        head = train(encoder)
        args.train_head.write_text(json.dumps(head, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    questions, historical, expected = records()
    predictions = []
    for q in questions:
        baseline, candidate = search(q["text"], encoder, head)
        predictions.append({"id": q["id"], "baseline": baseline, "candidate": candidate})
    if not args.train_head:
        coefficients = {key: head[key] for key in ("classes", "coef", "intercept")}
        digest = hashlib.sha256(json.dumps(coefficients).encode("utf-8")).hexdigest()
        frozen = historical["frozen_before_scoring"]
        if digest != frozen["head_sha256"]:
            raise SystemExit("Classifier weights have changed since the blind evaluation.")
        if (head["minimum"], head["margin"]) != (frozen["threshold"], frozen["margin"]):
            raise SystemExit("Thresholds differ from the blind evaluation.")
    else:
        print("Refitted head on the historical training inputs; evaluating with today's retrieval rules.")
    verify_replay(questions, predictions, historical, expected)


if __name__ == "__main__":
    main()
