"""Run a guest checkout in Edge/Chromium on a static build or its published URL."""

import argparse
from contextlib import contextmanager
import functools
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import re
import threading
import time
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


class Static(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


@contextmanager
def site_address(directory, url):
    if url:
        yield url.rstrip("/")
        return
    if not (directory / "index.html").is_file():
        raise SystemExit("Build the browser site before running verification.")
    handler = functools.partial(Static, directory=str(directory))
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            yield "http://127.0.0.1:" + str(server.server_port)
        finally:
            server.shutdown()
            worker.join()


def check_site(browser, base):
    ctx = browser.new_context(viewport={"width": 412, "height": 860})
    external, writes, errors = [], [], []
    target = urlsplit(base)

    def watch(req):
        url = urlsplit(req.url)
        if url.scheme in ("blob", "data"):
            return
        if (req.url == "https://sky-signal-consult.alsimbaevkarim.chatgpt.site/api/demo-ai/status"
                and req.method == "GET" and req.post_data is None):
            return
        if (url.scheme, url.netloc) != (target.scheme, target.netloc):
            external.append(req.url)
        if url.path.startswith("/api/") or req.method != "GET":
            writes.append((req.method, req.url))

    ctx.on("request", watch)
    page = ctx.new_page()
    page.on("pageerror", lambda exc: errors.append(str(exc)))
    page.goto(base)
    page.get_by_role("button", name="Помощник Sky").click()
    frame = page.frame_locator("sky-mascot-widget iframe")
    expect(frame.locator("#mode")).to_contain_text("В браузере", timeout=120000)

    def ask(text):
        frame.get_by_role("textbox", name="Сообщение помощнику").fill(text)
        frame.get_by_role("button", name="Отправить сообщение").click()
        expect(frame.locator("#message-input")).to_have_value("")

    # Inspect state only for assertions and a simulated retry of an already confirmed order.
    invoke = """async ([path, body]) => {
        const res = await fetch('/api/' + path, body ? {method:'POST',body:JSON.stringify(body)} : {});
        if (!res.ok) throw Error('HTTP ' + res.status);
        return await res.json();
    }"""

    ask("Учебная, 10, корпус 1. Мой бюджет 1500 рублей в месяц. У меня Archer C54. Скачиваю большие игры.")
    facts = frame.locator(".known-facts")
    expect(facts).to_contain_text("Учебная, 10, корпус 1")
    expect(facts).to_contain_text("Archer C54")
    preview = frame.locator(".chat-quote")
    saving = preview.locator(".wired-saving")
    expect(saving).to_contain_text("500 ₽ меньше")
    expect(saving).to_contain_text("100 Мбит/с")
    expect(saving).to_contain_text(re.compile("120 дней.+100"))
    assert page.evaluate(invoke, ["session", None])["view"]["offer"] == "H1000"
    saving.get_by_role("button", name="Выбрать «Хочу СкайНэт 100»").click()
    expect(preview).to_contain_text(re.compile(r"Первый платёж 1\s?300 ₽"))
    expect(saving).to_have_count(0)
    assert not page.evaluate(invoke, ["orders", None])["orders"]
    facts.get_by_role("button", name=re.compile("Изменить поле «Бюджет»")).click()
    budget = frame.get_by_label("Бюджет, ₽/мес.")
    expect(budget).to_have_value("1500")
    budget.fill("1600")
    frame.get_by_role("button", name="Сохранить", exact=True).click()
    expect(budget).to_have_value("1600")
    expect(frame.locator("#customer")).to_have_attribute("aria-busy", "false")
    frame.locator('details[data-disclosure="offers"] > summary').click()
    frame.locator("button.choice").filter(has=frame.get_by_text("Хочу СкайНэт 1000", exact=True)).click()
    frame.locator("button.choice").filter(has_text="Cudy WR3000").last.click()
    frame.get_by_role("button", name="Диалог", exact=True).click()
    expect(preview).to_contain_text(re.compile(r"5\s?300"))
    expect(saving).to_have_count(0)

    frame.locator("#photo-details summary").click()
    frame.get_by_role("button", name="Пример наклейки").click()
    read = frame.get_by_role("button", name="Прочитать модель", exact=True)
    read.click(timeout=120000)
    start = time.perf_counter()
    detected = frame.get_by_role("button", name="Подтвердить TP-Link Archer C64")
    expect(detected).to_be_visible(timeout=120000)
    print(f"Local OCR recognized Archer C64 in {time.perf_counter() - start:.1f}s.", flush=True)
    expect(preview).to_contain_text(re.compile(r"5\s?300"))
    detected.click()
    expect(preview).to_contain_text(re.compile(r"5\s?300 ₽ → 1\s?800 ₽"))
    expect(preview).to_contain_text(re.compile(r"Покупка за 3\s?500 ₽ больше не нужна"))
    expect(saving).to_have_count(0)
    ask("Если хочу купить роутер сам, на что смотреть?")
    expect(frame.locator("#messages .bubble:not(.user)").last).to_contain_text("гигабитные порты")

    assert not page.evaluate(invoke, ["orders", None])["orders"]
    revision = page.evaluate(invoke, ["session", None])["revision"]
    frame.get_by_role("button", name="Отправить заявку", exact=True).click()
    receipt = frame.locator("#step-panel .receipt")
    expect(receipt).to_contain_text(re.compile(r"SK-[A-F0-9]{8}"))
    reference = re.search(r"SK-[A-F0-9]{8}", receipt.inner_text()).group()
    assert page.evaluate(invoke, ["confirm", {"revision": revision}])["order"]["id"] == reference
    assert len(page.evaluate(invoke, ["orders", None])["orders"]) == 1

    frame.get_by_role("button", name="Оператор", exact=True).click()
    topic = frame.get_by_label("Тема обращения")
    expect(topic).to_be_focused()
    topic.select_option("equipment")
    assert not page.evaluate(invoke, ["session", None])["view"]["open_consultations"]
    frame.get_by_role("button", name="Передать сводку оператору").click()
    expect(frame.locator('[data-disclosure="handoff"]')).to_contain_text(re.compile(r"OP-[A-F0-9]{8}"))
    print("Quote corrected from 5300 to 1800; order and operator handoff confirmed separately.", flush=True)

    page.goto(base + "/status/")
    expect(page.get_by_text(reference, exact=False).first).to_be_visible(timeout=120000)
    page.goto(base + "/quality/")
    page.get_by_role("button", name="Проверить на этом компьютере").click()
    expect(page.locator("#live-status")).to_contain_text("Сценарий пройден", timeout=120000)
    assert len(page.evaluate(invoke, ["orders", None])["orders"]) == 1
    fresh = browser.new_context()
    clean = fresh.new_page()
    clean.goto(base + "/assistant/")
    assert not clean.evaluate(invoke, ["orders", None])["orders"]
    fresh.close()
    assert not external and not writes and not errors, (external, writes, errors)
    ctx.close()
    print("Receipts isolated; no order, address, image or chat message sent over the network in this scenario.", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--out", type=Path, default=Path(__file__).resolve().parents[2] / ".runtime" / "browser-site")
    source.add_argument("--url", help="already published static site URL")
    parser.add_argument("--channel", help="installed Chromium channel, e.g. msedge or chrome")
    args = parser.parse_args()
    with site_address(args.out.resolve(), args.url) as address, sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel=args.channel, headless=True)
        try:
            check_site(browser, address)
        finally:
            browser.close()
