"""Reproduce frozen original-label OCR trials. Source PDFs and frames stay outside the repo.

python evaluation/ocr_reserve.py --browser PATH --widget-sha SHA256 --output REPORT.json
An optional --sources directory supplies the unmodified, SHA-checked PDFs offline.
"""

import argparse
from collections import Counter
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import re
import sys
import tempfile
from threading import Thread
from urllib.request import urlopen

import fitz
from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from server import make_server

MANIFEST = Path(__file__).with_name("ocr_reserve_cases.json")
FROZEN = "9c0b9bf7dc7e56dc7d738d33b94fee6daefb0d2b539b87e10336c3b2c3665fc0"
MODEL_NAMES = {
    "Archer C50":"C50", "Archer C54":"C54", "Archer C64":"C64", "Cudy WR3000":"CUDY_WR3000",
    "Cudy M3000":"CUDY_M3000", "Deco M4":"DECO_M4", "TL-WR850N":"WR850N", "TL-WR740N":"WR740N",
}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def get_source(source, key, folder):
    if folder:
        content = (folder / (key + ".pdf")).read_bytes()
    else:
        with urlopen(source["pdf"], timeout=30) as src:
            content = src.read()
    if digest(content) != source["sha256"]:
        raise ValueError(f"Unexpected source bytes for {key}")
    return content


def prepared_frames(fixture, folder, temp):
    documents = {key:get_source(src, key, folder) for key, src in fixture["sources"].items()}
    frames = []
    for case in fixture["cases"]:
        with fitz.open(stream=documents[case["source"]], filetype="pdf") as doc:
            page = doc[case["page"] - 1]
            box = fitz.Rect(*case["page_box_pt"])
            bitmap = page.get_pixmap(matrix=fitz.Matrix(4, 4), clip=box, alpha=False)
            if (bitmap.width, bitmap.height) != (int(box.width)*4, int(box.height)*4):
                raise ValueError(f"Frame outside page: {case['key']}")
            picture = Image.frombytes("RGB", (bitmap.width, bitmap.height), bitmap.samples)
        if case.get("rotate_clockwise") == 90:
            picture = picture.transpose(Image.Transpose.ROTATE_270)
        path = temp / (case["key"] + ".png")
        picture.save(path)
        frames.append((case, path, digest(path.read_bytes())))
    return frames


def trial(panel, status, name, bounds, expected):
    for title, value in zip(("Слева", "Сверху", "Справа", "Снизу"), bounds):
        control = panel.get_by_role("slider", name=title)
        control.evaluate("(slider, value) => { slider.value = value; slider.dispatchEvent(new Event('input', {bubbles:true})); }", str(value))
        if control.input_value() != str(value):
            raise ValueError(f"Product did not accept frozen crop: {name}")
    panel.get_by_role("button", name="Прочитать модель", exact=True).click()
    terminal = re.compile("Похоже на|Не удалось уверенно|Локальное распознавание недоступно")
    status.filter(has_text=terminal).wait_for(timeout=90000)
    message = status.inner_text()
    actual = next((model for label, model in MODEL_NAMES.items() if label in message), None)
    if "недоступно" in message or ("Похоже на" in message and not actual):
        outcome = "runtime_error"
    elif actual == expected:
        outcome = "correct_model" if actual else "correct_abstention"
    else:
        outcome = "wrong_model" if actual else "missed_known"
    return {"expected":expected, "found":actual, "outcome":outcome}


def evaluate(browser, origin, frames, widget_digest, journal):
    page = browser.new_page()
    external_attempts = []
    def local_only(route):
        if route.request.url.startswith((origin + "/", "blob:", "data:")):
            route.continue_()
        else:
            external_attempts.append(route.request.resource_type)
            route.abort()
    page.context.route("**/*", local_only)
    page.goto(origin + "/site/")
    page.get_by_role("button", name=re.compile("Помощник Sky")).click()
    frame = page.frame_locator('iframe[title="Чат с помощником Sky"]')
    frame.locator("#photo-details summary").click()
    panel = frame.locator("#router-photo")
    status = panel.locator('[aria-live="polite"]')
    writes = []
    page.context.on("request", lambda req: writes.append(req.method) if req.method not in ("GET", "HEAD") else None)
    previous = {}
    if journal and journal.is_file():
        for line in journal.read_text(encoding="utf-8").splitlines():
            record = json.loads(line)
            if record["photo_js_sha256"] != widget_digest or record["fixture_sha256"] != FROZEN:
                raise ValueError("Observation journal belongs to a different implementation or case list")
            previous[record["case"], record["frame"]] = record
    results = []
    for case, path, image_sha in frames:
        row = {"case":case["key"], "input_sha256":image_sha}
        panel.locator("input[type=file]").set_input_files(path)
        status.filter(has_text="Выделите строку с моделью").wait_for(timeout=10000)
        for framing, bounds in [("whole", [0,0,100,100]), ("model_rectangle", case["widget_xyxy_pct"])]:
            cache = previous.get((case["key"], framing))
            if cache:
                if cache["input_sha256"] != image_sha:
                    raise ValueError("Resumed observation belongs to different source pixels")
                row[framing] = cache["result"]
            else:
                row[framing] = trial(panel, status, case["key"], bounds, case["expected"])
                if journal:
                    receipt = {"case":case["key"], "frame":framing, "input_sha256":image_sha,
                               "photo_js_sha256":widget_digest, "fixture_sha256":FROZEN, "result":row[framing]}
                    with journal.open("a", encoding="utf-8") as stream:
                        stream.write(json.dumps(receipt) + "\n")
            print(case["key"], framing, row[framing]["outcome"], flush=True)
        results.append(row)
    page.close()
    return {"observations":results, "resumed_observations":len(previous), "writes_in_final_browser_session":len(writes), "attempted_external_requests_in_final_browser_session":len(external_attempts),
            "by_framing":{k:dict(Counter(r[k]["outcome"] for r in results)) for k in ("whole","model_rectangle")}}


def overlap_notes(report, fixture):
    fcc_cases = {c["key"] for c in fixture["cases"] if fixture["sources"][c["source"]].get("exhibit")}
    rows = [r for r in report["observations"] if r["case"] in fcc_cases]
    report["fcc_only_by_framing"] = {k:dict(Counter(r[k]["outcome"] for r in rows)) for k in ("whole","model_rectangle")}
    report["overlap_with_other_holdout"] = {
        "case":"740-guide-printed-version",
        "other_case":"manufacturer_labels_holdout.json: manual-wr740v5",
        "other_pdf_sha256":"44e566e7ef66750a11da5b94cae5978ae3d5e0385b63d913799dd6e4042d8674",
        "assessment":"Visually the same underlying Wi-Fi-callout label artwork in different official manuals, crops, print layouts and input resolutions. Do not pool them as independent specimens. The FCC-only subset excludes this guide."
    }


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--sources", type=Path)
    cli.add_argument("--browser", type=Path)
    cli.add_argument("--widget-sha", required=True)
    cli.add_argument("--journal", type=Path, help="Optional append-only local checkpoint of completed observations")
    cli.add_argument("--output", type=Path, required=True)
    args = cli.parse_args()
    source = MANIFEST.read_bytes().replace(b"\r\n", b"\n")
    if digest(source) != FROZEN:
        raise ValueError("Reserved cases or coordinates changed")
    widget = ROOT / "static/photo.js"
    if digest(widget.read_bytes()) != args.widget_sha:
        raise ValueError("Widget differs from approved frozen version")
    with tempfile.TemporaryDirectory() as folder:
        temp = Path(folder)
        frames = prepared_frames(json.loads(source),args.sources,temp)
        with make_server(0, temp / "isolated.sqlite") as server:
            thread = Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                with sync_playwright() as pw:
                    browser = pw.chromium.launch(executable_path=args.browser, headless=True)
                    try:
                        engine = browser.version
                        report = evaluate(browser, f"http://127.0.0.1:{server.server_port}", frames, args.widget_sha, args.journal)
                    finally:
                        browser.close()
            finally:
                server.shutdown()
                thread.join()
    report.update(predeclared_cases_sha256=FROZEN, photo_js_sha256_start=args.widget_sha,
                  photo_js_sha256_finish=digest(widget.read_bytes()), browser=engine, pymupdf=fitz.VersionBind,
                  local_ocr_manifest_sha256=digest((ROOT / ".runtime/ocr/manifest.json").read_bytes()),
                  measured_utc=datetime.now(timezone.utc).isoformat(timespec="seconds"),
                  scope="6 physical-photo/artwork/guide samples from 5 documents, all TP-Link. Repeated crops and model families are correlated. No customer photos or human subjects. A matching guide used in another evaluation must not be counted as a second independent test.")
    overlap_notes(report, json.loads(source))
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    if report["photo_js_sha256_finish"] != args.widget_sha:
        raise ValueError("Widget changed during trials; discard this run")


if __name__ == "__main__":
    main()
