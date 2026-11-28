# /// script
# requires-python = ">=3.11"
# dependencies = ["pymupdf==1.27.2.3", "pillow==12.0.0", "playwright==1.65.2"]
# ///
"""Replay the published FCC/FAQ labels and two TP-Link manuals through the real site widget.

From the project root: python evaluation/replay_labels.py
Requires the local OCR assets, Edge or Chromium, PyMuPDF, Pillow and Playwright.
Use --sources DIR for an offline run. The expected names are the original source
IDs from the reports with their URL suffix (for example c50.pdf and a7.jpeg).
"""

import argparse
import json
import os
from collections import Counter
from datetime import datetime, timezone
from io import BytesIO
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from threading import Thread
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

try:
    import fitz
    from PIL import Image
    from playwright.sync_api import sync_playwright
except ModuleNotFoundError as exc:
    raise SystemExit(f"Missing evaluation dependency: {exc.name}. Run uv run evaluation/replay_labels.py, "
                     "or install PyMuPDF 1.27.2.3, Pillow 12.0.0 and Playwright 1.65.2 first.") from None

from ocr_reserve import ROOT, digest, make_server, trial


HERE = Path(__file__).resolve().parent
REPORTS = {"technical": HERE / "manufacturer_labels.json", "holdout": HERE / "manufacturer_labels_holdout.json"}


def source_bytes(source, offline):
    url = source["asset_url"]
    if offline:
        path = offline / (source["id"] + Path(urlsplit(url).path).suffix)
        data = path.read_bytes()
    else:
        request = Request(url, headers={"User-Agent": "Mozilla/5.0 (compatible; SkyNet label evaluation)"})
        with urlopen(request, timeout=40) as response:
            data = response.read()
    if digest(data) != source["asset_sha256"]:
        raise ValueError("Published source checksum differs for " + source["id"])
    return data


def frame(observation, data):
    geometry = observation["projection"]
    if "page_1based" in geometry:
        with fitz.open(stream=data, filetype="pdf") as doc:
            if "pdf_image_xref" in geometry:
                image_data = doc.extract_image(geometry["pdf_image_xref"])["image"]
                with Image.open(BytesIO(image_data)) as image:
                    return image.convert("RGB").crop(geometry["pixels_xyxy"])
            page = doc[geometry["page_1based"] - 1]
            zoom = geometry["pixels_per_point"]
            pixmap = page.get_pixmap(matrix=fitz.Matrix(zoom, zoom),
                                     clip=fitz.Rect(geometry["pdf_points_xyxy"]), alpha=False)
            return Image.frombytes("RGB", (pixmap.width, pixmap.height), pixmap.samples)
    with Image.open(BytesIO(data)) as image:
        return image.convert("RGB").crop(geometry["pixels_xyxy"])


def prepare(report_names, offline, temp):
    fixtures = []
    archived = {}
    for name in report_names:
        report = json.loads(REPORTS[name].read_text(encoding="utf-8"))
        archived[name] = report["implementation"]
        for source in report["sources"]:
            data = source_bytes(source, offline)
            for observation in source["observations"]:
                key = source["id"] + "-" + observation["framing"]
                path = temp / (key + ".png")
                with frame(observation, data) as image:
                    image.save(path)
                if digest(path.read_bytes()) != observation["input_sha256"]:
                    raise ValueError(f"Raster checksum differs for {key}. Reference render: PyMuPDF 1.27.2.3, Pillow 12.0.0.")
                top, bottom = observation["widget_crop_top_bottom_percent"]
                left, right = observation.get("widget_crop_left_right_percent", [0, 100])
                fixtures.append((name, key, path, [left, top, right, bottom],
                                 source["expected_catalog_id"], observation["outcome"]))
    return fixtures, archived


def installed_edge():
    for key in ("PROGRAMFILES(X86)", "PROGRAMFILES"):
        if os.environ.get(key):
            browser = Path(os.environ[key]) / "Microsoft/Edge/Application/msedge.exe"
            if browser.is_file():
                return browser
    return None


def replay(browser, origin, fixtures):
    page = browser.new_page()
    blocked = []

    def only_local_reads(route):
        request = route.request
        if request.url.startswith((origin + "/", "blob:", "data:")) and request.method in ("GET", "HEAD"):
            route.continue_()
        else:
            blocked.append({"method": request.method, "resource": request.resource_type})
            route.abort()

    page.context.route("**/*", only_local_reads)
    page.goto(origin + "/site/")
    page.get_by_role("button", name=re.compile("Помощник Sky")).click()
    chat = page.frame_locator('iframe[title="Чат с помощником Sky"]')
    chat.locator("#photo-details summary").click()
    panel = chat.locator("#router-photo")
    status = panel.locator('[aria-live="polite"]')
    rows = []
    for name, key, path, bounds, expected, archived in fixtures:
        panel.locator("input[type=file]").set_input_files(path)
        status.filter(has_text="Выделите строку с моделью").wait_for()
        measured = trial(panel, status, key, bounds, expected)
        rows.append({"set": name, "case": key, **measured, "archived_outcome": archived,
                     "matches_archive": measured["outcome"] == archived})
        print(f"{key}: {measured['outcome']} (archived {archived})", flush=True)
        panel.get_by_role("button", name="Убрать фото", exact=True).click()
        status.filter(has_text="Фото убрано").wait_for()
    return rows, blocked


def main():
    cli = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    cli.add_argument("--set", choices=["all", *REPORTS], default="all")
    cli.add_argument("--browser", type=Path, help="Chromium executable; defaults to installed Edge or Playwright Chromium")
    cli.add_argument("--sources", type=Path, help="Read original documents/images from a local directory instead of downloading them")
    cli.add_argument("--output", type=Path, help="Optional new JSON file for this run")
    args = cli.parse_args()
    if args.output and args.output.resolve() in REPORTS.values():
        cli.error("--output would overwrite a reference report")
    assets = ROOT / ".runtime/ocr"
    if not (assets / "eng.traineddata.gz").is_file():
        cli.error("Local OCR is missing. Run python prepare_ocr.py first.")
    names = REPORTS if args.set == "all" else [args.set]
    widget = ROOT / "static/photo.js"
    starting = digest(widget.read_bytes())
    with TemporaryDirectory(prefix="skynet-labels-") as folder:
        temp = Path(folder)
        fixtures, archived = prepare(names, args.sources, temp)
        with make_server(0, temp / "disposable.sqlite3") as server:
            thread = Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                with sync_playwright() as pw:
                    browser = pw.chromium.launch(executable_path=args.browser or installed_edge(), headless=True)
                    try:
                        version = browser.version
                        rows, blocked = replay(browser, f"http://127.0.0.1:{server.server_port}", fixtures)
                    finally:
                        browser.close()
            finally:
                server.shutdown()
                thread.join()
    report = {"measured_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
              "browser": version, "pymupdf": fitz.VersionBind, "pillow": Image.__version__,
              "photo_js_sha256": starting, "archive_implementation": archived,
              "archive_widget_matches_current": all(r["photo_js_sha256"] == starting for r in archived.values()),
              "outcomes": dict(Counter(r["outcome"] for r in rows)), "observations": rows,
              "blocked_network_requests": blocked, "current_widget_unchanged": starting == digest(widget.read_bytes())}
    if args.output:
        args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    matched = sum(r["matches_archive"] for r in rows)
    print(f"{matched}/{len(rows)} observed outcomes match the archive. Blocked network requests: {len(blocked)}.")
    if not report["archive_widget_matches_current"]:
        print("The reference reports used another widget version.")
    return int(matched != len(rows) or bool(blocked) or not report["current_widget_unchanged"])


if __name__ == "__main__":
    raise SystemExit(main())
