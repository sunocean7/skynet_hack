"""Exercise the released widget in Chromium with an intercepted, keyless model gateway."""

import argparse
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

from verify_browser import site_address


MODEL = "nvidia/nemotron-3-ultra-550b-a55b:free"
GATEWAY = "sky-signal-consult.alsimbaevkarim.chatgpt.site"
LESSON = "Я веду занятия онлайн и ученики видят мой экран."


def scenario(browser, base, upstream_status):
    calls, probes, assets, errors = [], [], {}, []
    with browser.new_context() as context:
        def route_request(route):
            request = route.request
            url = urlsplit(request.url)
            if url.netloc == urlsplit(base).netloc:
                return route.continue_()
            if url.hostname != GATEWAY:
                errors.append("Unexpected external destination: " + url.hostname)
                return route.abort()
            cors = {
                "Access-Control-Allow-Origin": base, "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
                "Access-Control-Allow-Headers": "Content-Type",
            }
            if request.method == "OPTIONS":
                return route.fulfill(status=204, headers=cors)
            if url.path == "/api/demo-ai/status" and request.method == "GET":
                probes.append(True)
                return route.fulfill(json={"enabled": True, "model": MODEL}, headers=cors)
            if url.path == "/api/demo-ai/interpret" and request.method == "POST":
                calls.append(request.post_data_json)
                result = {"label": "WORK", "clarification": None, "model": MODEL}
                return route.fulfill(status=upstream_status, json=result if upstream_status == 200 else {}, headers=cors)
            errors.append("Unexpected API route: " + url.path)
            return route.abort()

        def asset(response):
            name = urlsplit(response.url).path.rsplit("/", 1)[-1]
            if name in ("lexicon.mjs", "consultation.mjs"):
                assets[name] = response.headers.get("content-type", "")

        context.route("**/*", route_request)
        context.on("response", asset)
        page = context.new_page()
        page.on("pageerror", lambda exc: errors.append(str(exc)))
        page.goto(base)
        page.get_by_role("button", name="Помощник Sky").click()
        frame = page.frame_locator("sky-mascot-widget iframe")
        expect(frame.locator("#mode")).to_contain_text("В браузере", timeout=120000)

        def send(text):
            frame.get_by_role("textbox", name="Сообщение помощнику").fill(text)
            frame.get_by_role("button", name="Отправить сообщение").click()
            expect(frame.locator("#messages .bubble.user").last).to_contain_text(text)
            expect(frame.locator("#customer")).to_have_attribute("aria-busy", "false", timeout=15000)
            return page.evaluate("async () => (await fetch('/api/session')).json()")

        # An intentionally out-of-vocabulary private turn must not emit a classification request.
        private = send("Моя почта demo-private@example.invalid")
        assert not calls, calls
        assert private["state"]["usage"] is None and private["mode"] != "cloud-demo"
        result = send(LESSON)
        assert probes and len(calls) == 1, (probes, calls, errors)
        packet = calls[0]
        assert set(packet) == {"terms", "state"}
        assert packet["terms"] and all(type(i) is int for i in packet["terms"])
        assert packet["state"] == {"home": None, "router": None, "usage": None, "offer": None, "equipment": "keep"}
        if upstream_status == 200:
            expect(frame.locator("#mode")).to_contain_text("Nemotron 3 Ultra")
            assert result["state"]["usage"] == "work" and result["mode"] == "cloud-demo"
        else:
            expect(frame.locator("#mode")).to_contain_text("В браузере")
            assert result["state"]["usage"] is None and result["mode"] != "cloud-demo"
        assert len(assets) == 2 and all("javascript" in mime for mime in assets.values()), assets
        assert not errors, errors
        print(f"Gateway HTTP {upstream_status}: {result['mode']}, usage={result['state']['usage']}; "
              f"private message stayed local, {len(calls)} dictionary-only POST.", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=Path(__file__).resolve().parents[2] / ".runtime" / "browser-site")
    parser.add_argument("--channel", help="Installed Chromium channel, e.g. msedge")
    args = parser.parse_args()
    with site_address(args.out.resolve(), None) as base, sync_playwright() as pw:
        # Never contact the external gateway if request interception fails during the test.
        browser = pw.chromium.launch(channel=args.channel, args=[f"--host-resolver-rules=MAP {GATEWAY} 127.0.0.1"])
        try:
            scenario(browser, base, 200)
            scenario(browser, base, 429)
        finally:
            browser.close()
