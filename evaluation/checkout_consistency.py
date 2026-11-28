"""Follow checkout changes to their saved receipts in a real browser.

Run: python evaluation/checkout_consistency.py
Optional: --base URL to exercise a published demo with isolated browser sessions.
Requires Playwright and Microsoft Edge. Uses synthetic addresses and equipment.
"""
import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import sys
from tempfile import TemporaryDirectory
from threading import Thread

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
    page.locator("sky-mascot-widget .launcher").click()
    chat = page.frame_locator("sky-mascot-widget iframe")
    chat.get_by_role("button", name="Мой подбор", exact=True).click()
    expect(chat.locator("#summary-content .receipt strong").first).to_have_text("Завершено")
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
    args = parser.parse_args()
    with site(args.base) as base, sync_playwright() as p, p.chromium.launch(channel="msedge") as browser:
        for name, fn in (("address and completed receipt", prepared_at_home), ("eligible tariff card", lambda c, b: tariff_card(c, b, "H1")),
                         ("ineligible tariff card", lambda c, b: tariff_card(c, b, "H2")), ("custom address", custom_address)):
            with browser.new_context(viewport={"width":412,"height":840}) as context:
                print(name, fn(context, base), flush=True)
