"""Run the actual browser OCR on synthetic labels. Requires Pillow, Playwright and Chromium."""

import argparse
import json
import os
from pathlib import Path
import random
import re
import tempfile
from threading import Thread

from PIL import Image, ImageDraw, ImageFilter, ImageFont
from playwright.sync_api import sync_playwright

from server import make_server


ROOT = Path(__file__).resolve().parent
CASES = (
    ("simple-c50", "C50", ("Model: Archer C50",)),
    ("simple-c54", "C54", ("Model: Archer C54",)),
    ("simple-cudy", "CUDY_WR3000", ("Model: Cudy WR3000",)),
    ("slanted-c64", "C64", ("Wireless router", "Model: Archer C64", "Power: 12 V DC")),
    ("noisy-c54", "C54", ("TP-LINK WIRELESS ROUTER", "Model: Archer C54", "Ver: 1.0   9V DC", "DEMO UNIT 0007")),
    ("erased", None, ("HOME ROUTER", "Model: Archer C64", "Power: 12 V")),
    ("unknown", None, ("Wireless router", "Model: Archer C80", "Ver: 1.0")),
    ("class-only", None, ("AC1200", "Dual Band Wireless Router")),
    ("ssid-only", None, ("Wireless settings", "SSID: Archer C64", "Ver: 2.0")),
    ("two-models", None, ("Model: Archer C54", "Model: Archer C64")),
)


def label(folder, name, lines):
    canvas = Image.new("RGB", (690, max(132, len(lines) * 54 + 39)), "#eeece3")
    draw = ImageDraw.Draw(canvas)
    fonts = [Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts" / "arial.ttf",
             Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf")]
    font_path = next((path for path in fonts if path.is_file()), None)
    font = ImageFont.truetype(str(font_path), 34) if font_path else ImageFont.load_default(size=34)
    for index, line in enumerate(lines):
        draw.text((22, 20 + index * 54), line, font=font, fill="#202523")
    if name == "erased":
        draw.rectangle((20, 72, 500, 120), fill="#a0a0a0")
    if name == "noisy-c54":
        rng = random.Random(901)
        for _ in range(2600):
            draw.point((rng.randrange(canvas.width), rng.randrange(canvas.height)), fill=rng.choice(("#777777", "#bbbbbb")))
        canvas = canvas.filter(ImageFilter.GaussianBlur(0.55))
    if name == "slanted-c64":
        canvas = canvas.rotate(-2.5, Image.Resampling.BICUBIC, expand=True, fillcolor="#eeece3")
    path = folder / (name + ".png")
    canvas.save(path)
    return path


def run(browser, base_url, cases):
    page = browser.new_page()
    writes = []
    def collect(request):
        if request.method not in ("GET", "HEAD"):
            writes.append((request.method, request.url, request.post_data_buffer))

    page.context.on("request", collect)
    page.goto(base_url)
    page.locator("#photo-details").evaluate("(node) => node.open = true")
    panel = page.locator("#router-photo")
    status = panel.locator('[aria-live="polite"]')
    total = {"correct_model": 0, "correct_abstention": 0, "missed_known": 0, "wrong_model": 0, "runtime_error": 0}
    for name, expected, path in cases:
        panel.locator("input[type=file]").set_input_files(path)
        status.filter(has_text="Выделите строку с моделью").wait_for(timeout=8000)
        panel.get_by_role("button", name="Прочитать модель", exact=True).click()
        status.filter(has_text=re.compile("Похоже на|Не удалось уверенно|Локальное распознавание недоступно")).wait_for(timeout=42000)
        text = status.inner_text()
        match = re.search(r"Archer (C50|C54|C64)|Cudy (WR3000)", text)
        actual = (match[1] or "CUDY_WR3000") if match else None
        if "недоступно" in text:
            outcome = "runtime_error"
        elif actual and actual != expected:
            outcome = "wrong_model"
        elif actual:
            outcome = "correct_model"
        elif expected:
            outcome = "missed_known"
        else:
            outcome = "correct_abstention"
        total[outcome] += 1
        print(f"{name:<20} expected={str(expected):<12} found={str(actual):<12} {outcome}", flush=True)
    during_ocr = len(writes)
    accepted_enum_only = False
    if actual == "C64":
        with page.expect_response(lambda response: response.url == base_url + "/api/action"):
            panel.get_by_role("button", name="Подтвердить TP-Link Archer C64", exact=True).click()
        confirmations = writes[during_ocr:]
        if len(confirmations) == 1:
            method, url, data = confirmations[0]
            try:
                body = json.loads(data)
                accepted_enum_only = (method == "POST" and url == base_url + "/api/action" and
                                      set(body) == {"revision", "changes"} and type(body["revision"]) is int and
                                      body["changes"] == {"router": "C64"})
            except (ValueError, TypeError):
                pass
    print(f"Summary: {total}; writes while selecting and reading: {during_ocr}; "
          f"confirmation POST contained only enum and revision: {accepted_enum_only}", flush=True)
    page.close()
    return bool(during_ocr or not accepted_enum_only or total["wrong_model"] or total["runtime_error"] or total["missed_known"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--browser", type=Path, help="Path to a Chrome / Edge executable")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as folder:
        temp = Path(folder)
        samples = [(key, correct, label(temp, key, lines)) for key, correct, lines in CASES]
        samples += [("project-erased", None, ROOT / "static/demo-unreadable.png"),
                    ("project-clear", "C64", ROOT / "static/demo-label.png")]
        with make_server(0, temp / "demo.db") as httpd:
            thread = Thread(target=httpd.serve_forever, daemon=True)
            thread.start()
            try:
                with sync_playwright() as browser_tool:
                    browser = browser_tool.chromium.launch(executable_path=args.browser, headless=True)
                    try:
                        failed = run(browser, f"http://127.0.0.1:{httpd.server_port}", samples)
                    finally:
                        browser.close()
            finally:
                httpd.shutdown()
                thread.join()
    return int(failed)


if __name__ == "__main__":
    raise SystemExit(main())
