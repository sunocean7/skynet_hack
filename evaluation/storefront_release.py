"""Read-only offline storefront acceptance. No public website is contacted.

python evaluation/storefront_release.py --app-dir PATH_TO_CHECKOUT --edge PATH_TO_EDGE
Requires Python, lxml and Playwright. All HTTP traffic is limited to a fresh local server.
Printed output records the application commit and the detected navigation limitations.

Recorded 2026-11-28 on Windows with Edge 158.0.4370.45:
* Baseline ab90ddd: all 79 HTML routes reachable; payment help anchors #0 and #1
  had no target or action. The private-home named anchors really scrolled.
* Retest: site.js SHA-256 10a3e1395209ed9a63644560a649a7a7ff1f994dd4bba11e3b987505020f4eac,
  payment page SHA-256 ffef618756f9088d608670ff39863a3f0582d29ed2a2d33dee7d7fbca31433a7.
  The homepage and 78 other distinct pages resolve with 3,042 internal page pairs.
  All 288 snapshot assets and four shared resources served locally. No missing
  internal targets or unresolved plain fragment links. Twelve routes at each
  of 390x844 and 1440x900 opened the widget, with no browser errors, broken
  initially visible images, viewport overflow or attempts to send/write data.
  Both payment-help dialogs, FAQ, local order entry and explicit external-source
  notice worked on both layouts. Zero orders created.
* Scope: published-page snapshots, not accounts, payments or 79 integrations.
  No real customer traffic, real form submissions or external navigation tested.
"""

import argparse
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import json
import hashlib
from pathlib import Path
import re
import subprocess
import sys
import tempfile
from threading import Thread
from urllib.parse import unquote, urljoin, urlsplit
from urllib.request import build_opener, ProxyHandler

from lxml import html
from playwright.sync_api import sync_playwright


PAGES_IN_EDGE = [
    "/", "/internet/tarify/", "/internet/tarify/hochu-skynet-1000/",
    "/internet/tarify/tarif-internet-t-400-t-500/", "/internet/oborudovanie/Cudy-WR3000/",
    "/internet/oborudovanie/mesh-tp-link-deco-m4-3/", "/internet-v-chastnyj-dom/",
    "/biznes/videonablyudenie/", "/tv/pakety/", "/metody-oplaty/", "/vopros-otvet/populyarnye/", "/order/",
]
URLS = re.compile(r"""url\(\s*['"]?([^'")]+)""", re.I)


def fetch(base, path):
    with build_opener(ProxyHandler({})).open(base + path, timeout=12) as response:
        data = response.read()
        if response.status != 200 or not data:
            raise RuntimeError(f"Empty or unavailable: {path}")
        return data


def pages_and_assets(app, base):
    manifest = json.loads((app / "static/brandsite/pages.json").read_bytes())["pages"]
    graph, resources, externals, placeholders = {}, set(), set(), set()
    fragments, counts = defaultdict(Counter), Counter()
    def resource(path, raw):
        if not raw or raw.startswith(("data:", "blob:", "#")):
            return
        url = urlsplit(urljoin(base + path, raw))
        if url.netloc != urlsplit(base).netloc:
            externals.add((url.scheme, url.netloc))
        elif url.path:
            resources.add(url.path)
    for path in manifest:
        url = "/site" + path
        doc = html.fromstring(fetch(base, url).decode("utf-8"))
        assert doc.xpath("string(//body/@data-site-path)") == path and doc.xpath("//title/text()")
        ids = set(doc.xpath("//@id | //a/@name"))
        graph[path] = set()
        counts["html_forms"] += len(doc.xpath("//form"))
        counts["formactions"] += len(doc.xpath("//*[@formaction]"))
        counts["inline_event_attributes"] += len(doc.xpath("//@*[starts-with(name(),'on')]"))
        for a in doc.xpath("//a[@href] | //*[@data-go-section]"):
            raw = a.get("href") or a.get("data-go-section") or ""
            if "data-offline-link" in a.attrib:
                counts["local_info_links"] += 1
                if a.get("data-original"):
                    placeholders.add(a.get("data-original"))
            elif "data-open-sky" in a.attrib:
                continue
            elif raw.startswith("#"):
                fragment = unquote(raw[1:])
                next_element = a.getnext()
                if (fragment and fragment not in ids and
                        (next_element is None or next_element.get("itemprop") != "acceptedAnswer")):
                    fragments[path][fragment] += 1
            else:
                dest = urlsplit(urljoin(base + url, raw))
                if dest.netloc != urlsplit(base).netloc:
                    counts["direct_external_anchors"] += 1
                elif dest.path.startswith("/site/"):
                    graph[path].add(dest.path.removeprefix("/site"))
                elif dest.path:
                    resource(url, raw)
        for raw in doc.xpath("//@src | //@poster | //link/@href | //video/@poster"):
            resource(url, raw)
        for text in doc.xpath("//style/text() | //@style"):
            for raw in URLS.findall(text):
                resource(url, raw)
        for srcset in doc.xpath("//@srcset"):
            for variant in srcset.split(","):
                if variant.strip():
                    resource(url, variant.split()[0])
    unreachable_targets = set().union(*graph.values()) - set(graph)
    reachable = {"/"}
    while expanded := set().union(*(graph.get(path, set()) for path in reachable)) - reachable:
        reachable.update(expanded)
    asset_dir = app / "static/brandsite/assets"
    inventory = {"/static/brandsite/assets/"+p.name for p in asset_dir.iterdir() if p.is_file()}
    for path in sorted(resources | inventory):
        if path.endswith(".css"):
            for raw in URLS.findall(fetch(base, path).decode("utf-8", "replace")):
                resource(path, raw)
    def check(path):
        try:
            fetch(base, path)
        except Exception as exc:
            return (path, type(exc).__name__)
    with ThreadPoolExecutor(6) as pool:
        failures = [x for x in pool.map(check, sorted(resources | inventory)) if x]
    return {"manifest_pages":len(graph), "reachable_from_home":len(reachable & set(graph)),
            "missing_page_targets":sorted(unreachable_targets), "never_reached":sorted(set(graph)-reachable),
            "unique_html_edges":sum(map(len, graph.values())), "bundled_assets":len(inventory),
            "local_referenced_urls":len(resources), "fetched_resources_including_all_bundled_assets":len(resources | inventory),
            "resource_failures":failures, "external_asset_destinations":sorted(externals),
            "unresolved_plain_fragments":fragments, "distinct_info_destinations":len(placeholders), **counts}


def edge_check(base, edge, width):
    issues, writes, external, ctas, jumps, overflow, bad_images = [], [], [], {}, {}, [], {}
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=str(edge), headless=True)
        context = browser.new_context(viewport={"width":width,"height":844 if width < 800 else 900},
                                      service_workers="block", locale="ru-RU")
        def local_get(route):
            r = route.request
            if not r.url.startswith((base+"/","data:","blob:")):
                external.append(urlsplit(r.url).netloc)
                route.abort()
            elif r.method not in ("GET","HEAD"):
                writes.append(urlsplit(r.url).path)
                route.abort()
            else:
                route.continue_()
        context.route("**/*", local_get)
        page = context.new_page()
        page.on("pageerror", lambda e: issues.append(["javascript", str(e)[:130]]))
        page.on("response", lambda r: issues.append([r.status,urlsplit(r.url).path]) if r.status >= 400 else None)
        for path in PAGES_IN_EDGE:
            assert page.goto(base+"/site"+path).status == 200
            if page.evaluate("document.documentElement.scrollWidth > innerWidth+1"):
                overflow.append(path)
            broken = page.evaluate("""async () => (await Promise.all([...document.images].filter(i => {
                const r=i.getBoundingClientRect();return r.width>0&&r.height>0&&r.right>0&&r.left<innerWidth&&r.bottom>0&&r.top<innerHeight;
            }).map(async i=>{try {await i.decode();return null;} catch {return i.getAttribute('src');}}))).filter(Boolean)""")
            if broken:
                bad_images[path] = broken
            page.get_by_role("button",name=re.compile("Помощник Sky")).click()
            frame = page.frame_locator('iframe[title="Чат с помощником Sky"]')
            frame.get_by_role("heading",name="Чат с помощником Sky").wait_for(state="attached")
            page.get_by_role("button",name="Свернуть чат",exact=True).first.click()
            if path == "/order/":
                page.locator("#sky-application select").first.wait_for()
                ctas["local_application"] = page.locator("#sky-application").is_visible()
            if path == "/":
                archived = page.locator('a[data-original^="https://skynet.ru/"]:visible').first
                if archived.count():
                    archived.click()
                    dialog = page.locator('dialog[open]')
                    source = dialog.get_by_role("link",name="Открыть на skynet.ru ↗")
                    ctas["out_of_scope_opens_local_notice"] = source.is_visible() and urlsplit(source.get_attribute("href")).netloc == "skynet.ru"
                    dialog.get_by_role("button",name="Закрыть").click()
            if path.startswith("/vopros-otvet/"):
                faq = page.locator('a[aria-expanded]:visible').first
                before = faq.get_attribute("aria-expanded")
                faq.click()
                ctas["faq_toggles"] = faq.get_attribute("aria-expanded") != before
            if path == "/internet/tarify/tarif-internet-t-400-t-500/":
                link = page.locator('a.sk-action-button[href*="/site/order/"]:visible').first
                link.click()
                page.wait_for_url("**/site/order/**")
                ctas["tariff_to_order"] = urlsplit(page.url).path
            if path in ("/internet-v-chastnyj-dom/", "/metody-oplaty/"):
                wanted = [("tariffs","Выбрать тариф"),("channels","Выбрать пакет")] if path.startswith("/internet") else [
                    ("0","Система быстрых платежей"),("1","Банковская карта")]
                for fragment, label in wanted:
                    elements = page.locator("a").filter(has_text=re.compile(r"^\s*"+re.escape(label)))
                    visible = next((a for a in elements.all() if a.is_visible()), None)
                    if visible is None:
                        raise AssertionError(f"No visible link for {path} {label}")
                    visible.scroll_into_view_if_needed()
                    before = page.evaluate("window.scrollY")
                    visible.click()
                    dialog = page.locator('dialog[open]')
                    record = page.evaluate("""([f,y])=>({
                        target:!!document.getElementById(f)||document.getElementsByName(f).length>0,
                        scrollMoved:Math.abs(window.scrollY-y)>2})""",[fragment,before])
                    record["dialog"] = dialog.locator("h2").inner_text() if dialog.count() else None
                    if record["dialog"]:
                        assert record["dialog"] == label and not dialog.locator("input,form,a[href]").count()
                        dialog.get_by_role("button",name="Закрыть").click()
                    jumps[f"{path}#{fragment}"] = record
        version = browser.version
        context.close()
        browser.close()
    return {"viewport":width, "pages_with_opened_widgets":len(PAGES_IN_EDGE), "edge":version,
            "local_cta":ctas, "simulated_external_requests":sorted(set(external)),
            "blocked_writes":sorted(set(writes)), "browser_errors":issues, "fragment_interactions":jumps,
            "horizontal_overflow":overflow, "broken_visible_images":bad_images}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--app-dir",type=Path,required=True)
    parser.add_argument("--edge",type=Path,required=True)
    args=parser.parse_args()
    app = args.app_dir.resolve()
    sys.path.insert(0,str(app))
    from server import make_server
    git = subprocess.run(["git","-C",str(app),"rev-parse","--verify","HEAD"],text=True,capture_output=True)
    result = {"commit":git.stdout.strip() if git.returncode == 0 else None}
    result["source_fingerprints"] = {p:hashlib.sha256((app/p).read_bytes()).hexdigest() for p in (
        "static/brandsite/pages.json","static/brandsite/pages/849a7cdb14be.html","static/site.js")}
    with tempfile.TemporaryDirectory() as temp, make_server(0,Path(temp)/"offline.sqlite") as srv:
        thread=Thread(target=srv.serve_forever,daemon=True)
        thread.start()
        try:
            base=f"http://127.0.0.1:{srv.server_port}"
            result["http"] = pages_and_assets(app,base)
            result["edge"] = [edge_check(base,args.edge,w) for w in (390,1440)]
            with closing(srv.desk.connect()) as db:
                result["created_orders"] = db.execute("select count(*) from orders").fetchone()[0]
        finally:
            srv.shutdown()
            thread.join()
    http = result["http"]
    working_widgets = all(
        row["pages_with_opened_widgets"] == len(PAGES_IN_EDGE) and len(row["local_cta"]) == 4 and all(row["local_cta"].values())
        and not any(row[key] for key in ("blocked_writes", "simulated_external_requests", "browser_errors", "broken_visible_images", "horizontal_overflow"))
        and all(jump["dialog"] or jump["target"] and jump["scrollMoved"] for jump in row["fragment_interactions"].values())
        for row in result["edge"])
    result["passed"] = (http["manifest_pages"] == http["reachable_from_home"] == 79 and not result["created_orders"]
                        and not any(http.get(key) for key in ("unresolved_plain_fragments", "missing_page_targets", "resource_failures",
                                    "external_asset_destinations", "direct_external_anchors", "html_forms", "formactions"))
                        and working_widgets)
    print(json.dumps(result,indent=2,ensure_ascii=False))
    return 0 if result["passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
