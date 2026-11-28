"""Follow checkout changes to their saved receipts in a real browser.

Run: python evaluation/checkout_consistency.py
Optional: --base URL to exercise a published demo with isolated browser sessions.
Requires Playwright and Microsoft Edge. Uses synthetic addresses and equipment.
"""
import argparse
from contextlib import contextmanager
import os
from pathlib import Path
import re
import sys
from tempfile import TemporaryDirectory
from threading import Thread
from time import monotonic

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from server import make_server


@contextmanager
def site(base):
    if base:
        yield base.rstrip("/")
        return
    os.environ["SKYNET_LANGUAGE"] = "rules"
    with TemporaryDirectory() as td, make_server(0, Path(td) / "checkout.sqlite") as srv:
        thread = Thread(target=srv.serve_forever, daemon=True)
        thread.start()
        try:
            yield f"http://127.0.0.1:{srv.server_port}"
        finally:
            srv.shutdown()
            thread.join()


def read(page, key):
    return page.evaluate("async k => (await fetch('/api/' + k)).json()", key)


def seeded(context, base, home="H1"):
    page = context.new_page()
    page.goto(base + "/site/", wait_until="domcontentloaded")
    state = page.evaluate("""async home => {
      const {revision} = await (await fetch('/api/session')).json();
      const r=await fetch('/api/action',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({revision,changes:{home,usage:'downloads',router:'C64'}})});
      return r.json();
    }""", home)
    assert state["view"]["ready"]
    return page


def confirm(page):
    page.get_by_role("button", name="Подтвердить и отправить заявку", exact=True).click()
    expect(page.locator(".sky-form-status")).to_contain_text("принята")
    orders = read(page, "orders")["orders"]
    assert len(orders) == 1
    return orders[0]


def prepared_at_home(context, base):
    page = seeded(context, base)
    page.goto(base + "/site/order/")
    expect(page.get_by_label("Первый платёж", exact=True)).to_have_value(re.compile(r"1\s?800"))
    page.locator("#sky-home").select_option("H2")
    expect(page.get_by_role("button", name="Подтвердить и отправить заявку")).to_be_hidden()
    page.evaluate("window.dispatchEvent(new Event('focus'))")
    expect(page.locator("#sky-home")).to_have_value("H2")
    page.get_by_role("button", name="Проверить адрес", exact=True).click()
    expect(page.get_by_label("Первый платёж", exact=True)).to_have_value(re.compile(r"1\s?100"))
    order = confirm(page)
    assert order["quote"]["home_id"] == "H2" and order["quote"]["upfront_rub"] == 1100
    page.goto(base + "/operator/")
    for wanted in ("working", "closed"):
        card = page.locator("#orders-list article").first
        if wanted == "closed":
            card.get_by_role("combobox").select_option("declined")
        card.locator("button").last.click()
        expect(card.locator(".case-state")).to_have_text("В работе" if wanted == "working" else "Завершено")
    page.goto(base + "/site/order/")
    expect(page.locator(".sky-form-status")).to_contain_text("Завершено")
    expect(page.locator(".sky-form-status")).to_contain_text("Клиент отказался")
    page.locator("sky-mascot-widget .launcher").click()
    chat = page.frame_locator("sky-mascot-widget iframe")
    chat.get_by_role("button", name="Мой подбор", exact=True).click()
    expect(chat.locator("#summary-content .receipt strong").first).to_have_text("Завершено")
    expect(chat.locator("#summary-content .receipt").first).to_contain_text("Клиент отказался")
    return order["id"]


def router_label(context, base):
    page = seeded(context, base)
    page.locator("sky-mascot-widget .launcher").click()
    chat = page.frame_locator("sky-mascot-widget iframe")
    chat.get_by_text("Прочитать наклейку роутера", exact=True).click()
    expected = [("TP-Link Archer C54 Ver: 1.0", "C54"), ("Cudy M3000 V1.0", "CUDY_M3000"),
                ("Cudy M3000 V8.0", "UNKNOWN")]
    for label, model in expected:
        chat.get_by_role("button", name="Ввести модель вручную").click()
        chat.get_by_label("Модель роутера с наклейки").fill(label)
        chat.get_by_role("button", name="Подтвердить модель").click()
        if model == "UNKNOWN":
            expect(chat.locator("#photo-manual-entry")).to_contain_text("неизвестная")
        else:
            expect(chat.locator("#photo-manual-entry")).to_be_hidden()
        assert read(page, "session")["view"]["router"] == model
    return "3 equipment updates"


def ask(chat, text):
    replies = chat.locator("#messages .bubble:not(.user)")
    expect(replies.first).to_be_visible()
    previous_count = replies.count()
    chat.get_by_role("textbox", name="Сообщение помощнику").fill(text)
    chat.get_by_role("button", name="Отправить сообщение").click()
    expect(replies).to_have_count(previous_count + 1)
    return replies.last


def product_specification(context, base):
    page = context.new_page()
    page.goto(base + "/site/", wait_until="domcontentloaded")
    page.locator("sky-mascot-widget .launcher").click()
    chat = page.frame_locator("sky-mascot-widget iframe")
    reply = ask(chat, "У Cudy WR3000 антенны снимаются?")
    expect(reply).to_contain_text(re.compile(r"4|четыре", re.I))
    expect(reply).to_contain_text(re.compile(r"несъ[её]мн", re.I))
    source = reply.locator('a[href^="https://www.cudy.com/"]').first
    expect(source).to_be_visible()
    return source.get_attribute("href")


def conditional_order(context, base):
    page = seeded(context, base, "H4")
    page.locator("sky-mascot-widget .launcher").click()
    chat = page.frame_locator("sky-mascot-widget iframe")
    for request, answer in [
        ("Монтаж для меня допустим только до 300 рублей.", re.compile(r"300")),
        ("Снимаю ограничение на подключение. Интернет мне подходит только вместе с платным пакетом спортивных каналов.", re.compile(r"канал|пакет", re.I)),
    ]:
        expect(ask(chat, request)).to_contain_text(answer)
        status = page.evaluate("""async () => {
            const {revision} = await (await fetch('/api/session')).json();
            return (await fetch('/api/confirm', {method:'POST', headers:{'Content-Type':'application/json'},
                body:JSON.stringify({revision})})).status;
        }""")
        assert status == 422 and not read(page, "orders")["orders"]
    page.goto(base + "/site/order/")
    expect(page.locator(".sky-form-status")).to_contain_text("ТВ")
    expect(page.get_by_role("button", name="Подтвердить и отправить заявку")).to_be_hidden()
    return "2 confirmations refused, no orders"


def stale_checkout(context, base):
    page = seeded(context, base)
    page.goto(base + "/site/order/")
    expect(page.get_by_label("Первый платёж", exact=True)).to_have_value(re.compile(r"1\s?800"))
    # Another interface changes the same draft after the form has displayed it.
    page.evaluate("""async () => {
      const {revision} = await (await fetch('/api/session')).json();
      const reply = await fetch('/api/action',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({revision,changes:{home:'H2'}})});
      if (!reply.ok) throw Error('setup failed');
    }""")
    page.get_by_role("button", name="Подтвердить и отправить заявку").click()
    expect(page.get_by_label("Первый платёж", exact=True)).to_have_value(re.compile(r"1\s?100"))
    assert read(page, "orders")["orders"] == []
    order = confirm(page)
    assert order["quote"]["home_id"] == "H2" and order["quote"]["upfront_rub"] == 1100
    return order["id"]


def tariff_card(context, base, home):
    page = seeded(context, base, home)
    page.goto(base + "/site/internet/tarify/hochu-skynet-100/")
    page.locator('a.sk-action-button[href*="/site/order/"]').filter(has_text="Подключить").first.click()
    if home == "H2":
        alternative = page.get_by_role("button", name="Выбрать «Т-100»")
        expect(alternative).to_be_visible()
        expect(page.get_by_role("button", name="Подтвердить и отправить заявку")).to_be_hidden()
        alternative.click()
    expect(page.get_by_label("Тариф", exact=True)).to_have_value("Хочу СкайНэт 100" if home == "H1" else "Т-100")
    order = confirm(page)
    assert order["quote"]["offer_id"] == ("H100" if home == "H1" else "T100")
    assert order["quote"]["upfront_rub"] == (1300 if home == "H1" else 1100)
    return order["id"]


def custom_address(context, base):
    page = seeded(context, base)
    page.goto(base + "/site/order/")
    select = page.locator("#sky-home")
    select.select_option("CUSTOM")
    number, corpus = page.locator("#sky-number"), page.locator("#sky-corpus")
    number.fill("77")
    corpus.fill("3")
    check = page.get_by_role("button", name="Проверить адрес", exact=True)
    check.click()
    expect(page.get_by_label("Адрес", exact=True)).to_have_value("Учебная, 77, корпус 3")
    number.fill("78")
    expect(page.get_by_role("button", name="Подтвердить и отправить заявку")).to_be_hidden()
    check.click()
    expect(page.get_by_label("Адрес", exact=True)).to_have_value("Учебная, 78, корпус 3")
    order = confirm(page)
    assert order["kind"] == "coverage" and order["quote"]["home_label"] == "Учебная, 78, корпус 3"
    page.locator("sky-mascot-widget .launcher").click()
    chat = page.frame_locator("sky-mascot-widget iframe")
    chat.get_by_role("button", name="Мой подбор", exact=True).click()
    expect(chat.locator("#pick-home option:checked")).to_have_text("Учебная, 78, корпус 3")
    return order["id"]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base")
    parser.add_argument("-k", default="", help="run only scenarios whose name contains this text")
    args = parser.parse_args()
    with site(args.base) as base, sync_playwright() as p, p.chromium.launch(channel="msedge") as browser:
        # The hosted demo starts the Python runtime in the browser after navigation.
        timeout = 75000 if args.base else 10000
        expect.set_options(timeout=timeout)
        cases = [
            ("cited router specification", product_specification),
            ("conditional order", conditional_order),
            ("address and completed receipt", prepared_at_home),
            ("eligible tariff card", lambda c, b: tariff_card(c, b, "H1")),
            ("ineligible tariff card", lambda c, b: tariff_card(c, b, "H2")),
            ("custom address", custom_address),
            ("manual router labels", router_label),
            ("concurrently changed draft", stale_checkout),
        ]
        selected = [(name, fn) for name, fn in cases if args.k.lower() in name.lower()]
        if not selected:
            parser.error("no matching scenario")
        failures = []
        for name, fn in selected:
            with browser.new_context(viewport={"width":412,"height":840}) as context:
                context.set_default_timeout(timeout)
                started = monotonic()
                try:
                    print("PASS", name, fn(context, base), f"({monotonic() - started:.1f}s)", flush=True)
                except Exception as error:
                    failures.append(name)
                    print("FAIL", name, str(error), file=sys.stderr, flush=True)
        if failures:
            sys.exit(f"{len(failures)}/{len(selected)} failed: {', '.join(failures)}")
