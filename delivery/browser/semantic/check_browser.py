"""Verify the published article router in a fresh Chromium mobile viewport."""
import argparse
from pathlib import Path
import sys
import time
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright
from replay_records import records, verify_replay

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
sys.path.insert(0, str(HERE.parent))
from verify_browser import site_address


def send_question(page, text):
    replies = page.locator("#messages .bubble:not(.user)")
    count = replies.count()
    started = time.perf_counter()
    page.get_by_role("textbox", name="Сообщение помощнику").fill(text)
    page.get_by_role("button", name="Отправить сообщение").click()
    expect(replies).to_have_count(count + 1, timeout=10000)
    message = page.evaluate("async () => (await (await fetch('/api/session')).json()).messages.at(-1)")
    assert message["role"] == "assistant" and message["text"]
    return message, time.perf_counter() - started


def cited_placement(message):
    trace = {"mode": "related-material", "model": "RuBERT-tiny2", "passage_ids": ["wifi-placement"]}
    return (message.get("trace") == trace
            and any(source["url"].startswith("https://www.tp-link.com/") for source in message.get("sources", [])))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--directory", type=Path, default=ROOT / ".runtime/browser-site")
    parser.add_argument("--url")
    parser.add_argument("--browser", help="Path to a Chromium-based browser, e.g. msedge.exe")
    args = parser.parse_args()
    corpus, historical, expected = records()
    queries = [row["text"] for row in corpus]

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
        rules_worker = next(worker for worker in page.workers if urlsplit(worker.url).path == "/runtime/worker.js")
        text = next(q["text"] for q in corpus if q["id"] == "q01")
        ready_at_open = rules_worker.evaluate("() => semanticReady")
        first, elapsed = send_question(page, text)
        cited = cited_placement(first)
        print(f"First chat question: {elapsed:.2f} s; ready before typing: {ready_at_open}; "
              f"answer: {'cited article' if cited else 'baseline'}")
        if ready_at_open:
            assert cited, first
        # A slow initial transfer may legitimately use the bounded fallback.
        rules_worker.evaluate("""async () => {
          const deadline = performance.now() + 60000;
          while (!semanticReady && performance.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, 100));
          }
          if (!semanticReady) throw Error("Chat's background article encoder did not load");
        }""")
        warm, elapsed = send_question(page, text)
        assert cited_placement(warm), warm
        expect(page.locator("#messages .bubble:not(.user)").last.get_by_role("link").first).to_be_visible()
        print(f"Warm chat question: {elapsed:.2f} s; cited article")
        # Open an isolated interpreter with the rules and corpus served by this URL.
        lexical = rules_worker.evaluate("""async queries => {
          const py = await loadPyodide({indexURL: "/runtime/"});
          const response = await fetch("/runtime/rules.zip");
          if (!response.ok) throw Error("Could not load the deployed rules");
          py.unpackArchive(await response.arrayBuffer(), "zip", {extractDir: "/app"});
          py.globals.set("queries_json", JSON.stringify(queries));
          return JSON.parse(py.runPython(`
import json, sys
sys.path.insert(0, "/app")
import grounding
results = []
for text in json.loads(queries_json):
    eligible = bool(grounding.question_only(text))
    articles = grounding.retrieve(text) if eligible else []
    results.append([eligible, articles[0]["id"] if articles else None])
json.dumps(results)
          `));
        }""", queries)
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
        }""", queries)
        predictions = []
        for q, (eligible, exact), raw in zip(corpus, lexical, run["answers"], strict=True):
            candidate = exact or (raw if eligible else None)
            predictions.append({"id": q["id"], "baseline": exact, "candidate": candidate})
        print(f"RuBERT startup {run['loading']/1000:.2f} s")
        verify_replay(corpus, predictions, historical, expected)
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
