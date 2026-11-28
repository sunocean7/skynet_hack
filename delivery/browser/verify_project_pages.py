"""Verify the team landing page, embedded stand and independent offline chat."""
import argparse
import re
from urllib.parse import urljoin, urlsplit

from playwright.sync_api import expect, sync_playwright


def verify(browser, base):
    with browser.new_context() as context:
        page = context.new_page()
        page.goto(base, wait_until="domcontentloaded")
        expect(page.locator("header")).to_contain_text("Учебный проект команды #1HP")
        direct = page.get_by_role("link", name="Открыть чат отдельно")
        expect(direct).to_have_attribute("href", urlsplit(base).path + "assistant/")
        site = page.frame_locator("iframe[data-site]")
        site.get_by_role("button", name="Помощник Sky").click(timeout=60000)
        expect(site.frame_locator("sky-mascot-widget iframe").locator("#mode")).to_contain_text("В браузере", timeout=120000)
        assert page.url == base, page.url
        print("Embedded public consultation opened on the team URL.", flush=True)

        direct.click()
        expect(page.locator("#mode")).to_contain_text("В браузере", timeout=120000)
        page.goto(urljoin(base, "quality/"))
        page.locator("#save-offline").click()
        expect(page.locator("#offline-status")).to_contain_text("Готово", timeout=180000)
        context.set_offline(True)
        page.goto(base)
        fallback = page.frame_locator("iframe[data-site]")
        expect(fallback.locator("#mode")).to_contain_text("В браузере", timeout=90000)
        fallback.locator("#message-input").fill("Учебная, 10, корпус 1. У меня Archer C54. Скачиваю большие игры.")
        fallback.locator("#send").click()
        expect(fallback.locator(".known-facts")).to_contain_text("Archer C54", timeout=20000)
        fallback.locator("#chat-confirm").click()
        expect(fallback.locator("#step-panel .receipt")).to_contain_text(re.compile(r"SK-[A-F0-9]{8}"))
        assert page.url == base, page.url
        print("Direct chat, offline landing fallback and local receipt verified.", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", required=True, help="public or local URL including the project mount")
    parser.add_argument("--channel", help="installed Chromium browser, e.g. msedge")
    args = parser.parse_args()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel=args.channel)
        try:
            verify(browser, args.url.rstrip("/") + "/")
        finally:
            browser.close()
