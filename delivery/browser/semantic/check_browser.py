"""Verify the published article router in a fresh Chromium mobile viewport."""
import argparse
import json
from pathlib import Path
import sys
import time
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
sys.path.insert(0, str(HERE.parent))
from verify_browser import site_address


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--directory", type=Path, default=ROOT / ".runtime/browser-site")
    parser.add_argument("--url")
    parser.add_argument("--browser", help="Path to a Chromium-based browser, e.g. msedge.exe")
    args = parser.parse_args()
    corpus = json.loads((ROOT / "evaluation/semantic_questions.json").read_text(encoding="utf-8"))["questions"]
    frozen = json.loads((ROOT / "evaluation/semantic_holdout_results.json").read_text(encoding="utf-8"))["predictions"]
    # The guard and exact-phrase lookup run in the same Python implementation online and offline.
    sys.path.insert(0, str(ROOT))
    import grounding

    with site_address(args.directory, args.url) as base, sync_playwright() as p:
        browser = p.chromium.launch(executable_path=args.browser)
        context = browser.new_context(viewport={"width": 393, "height": 852}, is_mobile=True, has_touch=True)
        traffic, errors = [], []
        context.on("request", lambda req: traffic.append((req.method, req.url)))
        page = context.new_page()
        page.on("pageerror", lambda error: errors.append(str(error)))
        start = time.perf_counter()
        page.goto(base + "/assistant/", wait_until="domcontentloaded")
        expect(page.locator("#mode")).to_contain_text("В браузере", timeout=120000)
        print(f"Cold session {time.perf_counter()-start:.2f} s")
        # An independent copy of the actual shipped worker checks scores for every frozen question.
        run = page.evaluate("""async queries => {
          const now = performance.now(), worker = new Worker('/runtime/semantic/encoder-worker.js');
          return await new Promise((resolve, reject) => {
            let loading, answers = [];
            const timeout = setTimeout(() => { worker.terminate(); reject(Error('Worker timeout')); }, 90000);
            worker.onerror = e => { clearTimeout(timeout); reject(Error(e.message)); };
            worker.onmessage = ({data}) => {
              if ('ready' in data) {
                if (!data.ready) { clearTimeout(timeout); worker.terminate(); reject(Error('Model unavailable')); return; }
                loading = performance.now() - now;
              } else { answers.push(data.paper); }
              if (answers.length === queries.length) {
                clearTimeout(timeout); worker.terminate(); resolve({loading, answers}); return;
              }
              const idx = answers.length;
              worker.postMessage({id: idx, text: queries[idx]});
            };
          });
        }""", [row["text"] for row in corpus])
        for q, raw, result in zip(corpus, run["answers"], frozen, strict=True):
            candidate = result["baseline"] or (raw if grounding.question_only(q["text"]) else None)
            assert candidate == result["candidate"], (q["id"], candidate)
        print(f"RuBERT startup {run['loading']/1000:.2f} s; all {len(frozen)} frozen predictions reproduced")
        text = next(q["text"] for q in corpus if q["id"] == "q01")
        page.get_by_role("textbox", name="Сообщение помощнику").fill(text)
        page.get_by_role("button", name="Отправить сообщение").click()
        expect(page.get_by_text("Возможно, вам поможет материал", exact=False).last).to_be_visible(timeout=10000)
        message = page.evaluate("async () => (await (await fetch('/api/session')).json()).messages.at(-1)")
        assert message["trace"] == {"mode": "related-material", "model": "RuBERT-tiny2", "passage_ids": ["wifi-placement"]}
        assert message["sources"][0]["url"].startswith("https://www.tp-link.com/")
        assert not errors, errors
        origin = urlsplit(base)
        for method, url in traffic:
            parsed = urlsplit(url)
            if parsed.scheme in ("blob", "data"):
                continue
            assert (parsed.scheme, parsed.netloc) == (origin.scheme, origin.netloc), url
            assert method == "GET" and not parsed.path.startswith("/api/"), (method, url)
        print("Actual chat shows a cited suggestion; all observed HTTP requests were same-origin static reads.")
        browser.close()


if __name__ == "__main__":
    main()
