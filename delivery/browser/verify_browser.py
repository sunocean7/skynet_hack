"""Exercise a fresh browser profile against a static file server. No Python API server."""
import argparse
import functools
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import threading

from playwright.sync_api import sync_playwright

class Static(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--out", type=Path, default=Path(__file__).resolve().parents[2] / ".runtime" / "browser-site")
parser.add_argument("--channel", help="installed Chromium channel, e.g. msedge or chrome; defaults to Playwright Chromium")
args = parser.parse_args()
root = args.out.resolve()
if not (root / "index.html").is_file():
    parser.error("Build the browser site before running verification.")
with ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Static, directory=str(root))) as http:
    threading.Thread(target=http.serve_forever, daemon=True).start()
    base = "http://127.0.0.1:" + str(http.server_port)
    with sync_playwright() as p:
        browser = p.chromium.launch(channel=args.channel, headless=True)
        ctx = browser.new_context(viewport={"width":412, "height":860})
        external, api, errors = [], [], []
        def watch(req):
            if req.url.startswith(("blob:", "data:")): return
            if not req.url.startswith(base + "/"): external.append(req.url)
            if "/api/" in req.url or req.method != "GET": api.append((req.method, req.url))
        ctx.on("request", watch)
        page = ctx.new_page()
        page.on("console", lambda msg: print(msg.type, msg.text[:1600]) if msg.type == "error" else None)
        page.on("pageerror", lambda exc: errors.append(str(exc)))
        page.goto(base)
        page.get_by_role("button", name="Спросить Ская").click()
        frame = page.frame_locator("sky-mascot-widget iframe")
        frame.locator("#mode").filter(has_text="В браузере").wait_for(timeout=90000)
        print("Real storefront and widget ready.", flush=True)
        frame.locator("#photo-details summary").click()
        frame.get_by_role("button", name="Пример наклейки").click()
        frame.get_by_role("button", name="Прочитать модель").click()
        frame.get_by_role("button", name="Подтвердить TP-Link Archer C64").wait_for(timeout=60000)
        print("Local OCR read the example label and asks to confirm.", flush=True)
        invoke = """async a => {const [path,body]=a; const r=await fetch('/api/'+path,body ? {method:'POST',body:JSON.stringify(body)}:{});return [r.status,await r.json()]}"""
        def call(path, body=None):
            status, val = page.evaluate(invoke, [path, body])
            assert status == 200, (status, val)
            return val
        session = call("session")
        first = call("action", {"revision":session["revision"],"changes":{"home":"H1","usage":"downloads","router":"C54","offer":"H1000","equipment":"add"}})
        assert first["view"]["quote"]["upfront_rub"] == 5300
        corrected = call("message", {"revision":first["revision"],"text":"Поправка: на наклейке Archer C64. Оставлю свой роутер."})
        assert corrected["view"]["quote"]["upfront_rub"] == 1800
        checked = call("message", {"revision":corrected["revision"],"text":"Если хочу купить роутер сам, на что смотреть?"})
        assert "гигабитные порты" in checked["messages"][-1]["text"]
        order = call("confirm", {"revision":checked["revision"]})["order"]
        duplicate = call("confirm", {"revision":checked["revision"]})["order"]
        assert order["id"] == duplicate["id"]
        page.goto(base + "/status/")
        page.get_by_text(order["id"], exact=False).first.wait_for(timeout=90000)
        assert len(call("orders")["orders"]) == 1
        print("Correction 5300 -> 1800; duplicate confirmation and navigation to ticket verified.", flush=True)
        assert not api and not external and not errors, (api, external, errors)
        clean = browser.new_page()
        clean.goto(base + "/assistant/")
        assert len(clean.evaluate(invoke,["orders",None])[1]["orders"]) == 0
        print("Different visitor sees no tickets. All network requests static GETs.", flush=True)
        browser.close()
    http.shutdown()
