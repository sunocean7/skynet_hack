"""Verify the published static demo with a clean browser, then cut its network."""
import argparse
from contextlib import contextmanager
import functools
import hashlib
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
import threading
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


@contextmanager
def two_releases(directory):
    """Serve a second fixture release with one small new file that initially fails."""
    manifest_path = "/runtime/offline-manifest.json"
    original = (directory / manifest_path[1:]).read_bytes()
    extra_path = "/runtime/offline-verification.txt"
    extra = b"offline verification fixture"
    entries = json.loads(original) + [{"url": extra_path, "bytes": len(extra), "sha256": hashlib.sha256(extra).hexdigest()}]
    upgrade = json.dumps(entries, separators=(",", ":")).encode()
    original_worker = (directory / "service-worker.js").read_bytes()
    updated_worker = original_worker.replace(hashlib.sha256(original).hexdigest().encode(),
                                             hashlib.sha256(upgrade).hexdigest().encode())
    assert updated_worker != original_worker
    state = {"upgrade": False, "serve_extra": False}

    class Fixture(SimpleHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def end_headers(self):
            # A clean offline run must be able to use the saved service-worker cache.
            self.send_header("Cache-Control", "no-store")
            super().end_headers()

        def do_GET(self):
            path = urlsplit(self.path).path
            if state["upgrade"] and path in (manifest_path, "/service-worker.js", extra_path):
                if path == extra_path and not state["serve_extra"]:
                    self.send_error(503)
                    return
                data, mime = {manifest_path: (upgrade, "application/json"),
                              "/service-worker.js": (updated_worker, "text/javascript"),
                              extra_path: (extra, "text/plain")}[path]
                self.send_response(200)
                self.send_header("Content-Type", mime)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
                return
            super().do_GET()

    with ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Fixture, directory=str(directory))) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}", state
        finally:
            server.shutdown()
            thread.join()


def exercise(browser, base, fixture=None):
    context = browser.new_context(viewport={"width": 412, "height": 860})
    mount = urlsplit(base).path.rstrip("/")
    page = context.new_page()
    loaded = []
    context.on("request", lambda request: loaded.append(urlsplit(request.url).path))
    page.goto(base + "/")
    page.goto(base + "/quality/")
    expect(page.locator("#save-offline")).to_be_enabled()
    assert not page.evaluate("(path) => navigator.serviceWorker.getRegistration(path).then(Boolean)", mount + "/")
    assert not any(path.endswith(("pyodide.asm.wasm", "eng.traineddata.gz")) for path in loaded)
    page.locator("#save-offline").click()
    status = page.locator("#offline-status")
    expect(status).to_contain_text(re.compile("Готово|прервалось|не завершилась|Сайт обновляется|Недостаточно"), timeout=240000)
    assert status.inner_text().startswith("Готово"), status.inner_text()
    print("Opt-in preparation completed.", flush=True)

    context.set_offline(True)
    # The hosting service redirects escaped parentheses to the literal catalogue URL.
    page.goto(base + "/site/internet/oborudovanie/CUDY-M3000-(1-Pack)-Mesh-sistema-Wi-Fi-6-AX3000/")
    expect(page.locator("body")).to_contain_text("CUDY", ignore_case=True)
    page.goto(base + "/?guestLabel=check-private-query")
    page.reload()
    page.locator("sky-mascot-widget button.launcher").click()
    frame = page.frame_locator("sky-mascot-widget iframe")
    expect(frame.locator("#mode")).to_contain_text("В браузере", timeout=90000)
    frame.locator("#message-input").fill("Учебная, 10, корпус 1. У меня Archer C54. Скачиваю большие игры.")
    frame.locator("#send").click()
    expect(frame.locator(".known-facts")).to_contain_text("Archer C54", timeout=20000)
    frame.locator("#photo-details summary").click()
    frame.get_by_role("button", name="Пример наклейки").click()
    frame.get_by_role("button", name="Прочитать модель", exact=True).click()
    confirm = frame.get_by_role("button", name="Подтвердить TP-Link Archer C64")
    expect(confirm).to_be_visible(timeout=120000)
    confirm.click()
    frame.get_by_role("button", name="Отправить заявку", exact=True).click()
    receipt = frame.locator("#step-panel .receipt")
    expect(receipt).to_contain_text(re.compile(r"SK-[A-F0-9]{8}"))
    reference = re.search(r"SK-[A-F0-9]{8}", receipt.inner_text()).group()
    page.goto(base + "/status/")
    page.reload()
    expect(page.get_by_text(reference, exact=False).first).to_be_visible(timeout=90000)
    fresh = context.new_page()
    fresh.goto(base + "/assistant/")
    assert not fresh.evaluate("() => fetch('/api/orders').then(r => r.json()).then(r => r.orders.length)")
    keys = fresh.evaluate("""async () => {
      const keys = [];
      for (const name of await caches.keys()) {
        if (name.startsWith('sky:offline:')) {
          for (const request of await (await caches.open(name)).keys()) keys.push(request.url);
        }
      }
      return keys;
    }""")
    assert keys and not any(urlsplit(url).query or urlsplit(url).path.startswith("/api/") for url in keys)
    assert all(urlsplit(url).path.startswith(mount + "/") for url in keys)
    if any(urlsplit(url).path == mount + "/runtime/semantic/model-0.bin" for url in keys):
        # The optional encoder warms after the first answer. Exercise the actual message form.
        expect(fresh.locator("#mode")).to_contain_text("В браузере", timeout=90000)
        question = "Двушка длинная, коробочка стоит у входной двери. Куда её лучше перенести, чтобы в детской тоже ловило?"
        for attempt in range(8):
            count = fresh.locator("#messages .bubble").count()
            fresh.locator("#message-input").fill(question)
            fresh.locator("#send").click()
            expect(fresh.locator("#messages .bubble")).to_have_count(count + 2, timeout=10000)
            trace = fresh.evaluate("() => fetch('/api/session').then(r => r.json()).then(s => s.messages.at(-1).trace)")
            if trace and trace.get("mode") == "related-material":
                break
            fresh.wait_for_timeout(650)
        assert trace and trace.get("model") == "RuBERT-tiny2" and trace.get("passage_ids") == ["wifi-placement"], trace
        print("Offline Russian semantic help selected the router placement source in a new chat.", flush=True)
    fresh.close()
    print(f"Offline reload, fresh tab, OCR, consent, receipt {reference}, separate visitor and static-only cache verified.", flush=True)
    if fixture is not None:
        context.set_offline(False)
        fixture["upgrade"] = True
        page.goto(base + "/quality/")
        page.locator("#save-offline").click()
        expect(page.locator("#offline-status")).to_contain_text("Предыдущая версия", timeout=100000)
        context.set_offline(True)
        page.goto(base + "/status/")
        expect(page.get_by_text(reference, exact=False).first).to_be_visible(timeout=90000)
        context.set_offline(False)
        fixture["serve_extra"] = True
        page.goto(base + "/quality/")
        page.locator("#save-offline").click()
        expect(page.locator("#offline-status")).to_contain_text("Готово", timeout=100000)
        context.set_offline(True)
        saved_extra = page.evaluate("() => fetch('/runtime/offline-verification.txt').then(r => r.text())")
        assert saved_extra == "offline verification fixture"
        print("Interrupted release update preserved the old site; retry activated the complete new snapshot.", flush=True)
    context.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--out", type=Path, default=Path(__file__).resolve().parents[2] / ".runtime/browser-site")
    group.add_argument("--url", help="published site with service-worker support")
    parser.add_argument("--channel", help="local browser, for example msedge")
    args = parser.parse_args()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel=args.channel, headless=True)
        try:
            if args.url:
                exercise(browser, args.url.rstrip("/"))
            else:
                with two_releases(args.out.resolve()) as (site, release):
                    exercise(browser, site, release)
        finally:
            browser.close()
