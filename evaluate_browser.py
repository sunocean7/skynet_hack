"""Replay frozen customer stories in a real local Edge and save visible outcomes.

From a prepared portable copy (or run launch.py --prepare once first):
    python evaluate_browser.py --temporary-playwright --output browser-result.json
No installed browser is downloaded. Temporary Playwright is removed on exit.
Each visitor has a new browser context. The launcher receives a temporary SQLite
file, so the run never changes a person's demo queue.
"""

import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import signal
import socket
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlsplit
from urllib.request import ProxyHandler, build_opener


ROOT = Path(__file__).resolve().parent
SUITE = ROOT / "evaluation" / "browser_customers.json"
DEPENDENCY = "playwright==1.65.2"
LOOPBACK = build_opener(ProxyHandler({}))


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def portable_fingerprint(root):
    """Include all shipped runtime source and front-end assets, excluding databases and results."""
    files = sorted([*root.glob("*.py"), *root.glob("*.json"), *root.glob("*.cmd"),
                    *(p for p in (root / "static").rglob("*") if p.is_file())])
    files = [f for f in files if not f.name.startswith("evaluate_")]
    fingerprint = hashlib.sha256()
    for file in files:
        fingerprint.update(file.relative_to(root).as_posix().encode() + b"\0" + bytes.fromhex(sha256(file)))
    result = {"sha256": fingerprint.hexdigest(), "files": len(files)}
    if (root / ".git").exists():
        try:
            revision = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"], check=True,
                                      capture_output=True, text=True, timeout=10)
            changes = subprocess.run(["git", "-C", str(root), "status", "--porcelain", "--untracked-files=no"],
                                     check=True, capture_output=True, text=True, timeout=10)
            result.update(git_commit=revision.stdout.strip(), tracked_tree_clean=not changes.stdout.strip())
        except (OSError, subprocess.SubprocessError):
            pass
    return result


def replay_with_temporary_driver():
    """Load Windows extension DLLs only in a child, then remove the entire dependency folder."""
    with tempfile.TemporaryDirectory(prefix="skynet-playwright-") as scratch:
        target = Path(scratch) / "driver"
        subprocess.run([sys.executable, "-m", "pip", "install", "--no-cache-dir", "--disable-pip-version-check",
                        "--target", str(target), DEPENDENCY], check=True)
        bootstrap = ("import runpy,sys; driver,script=sys.argv[1:3]; sys.path.insert(0,driver); "
                     "sys.argv=[script,*sys.argv[3:]]; runpy.run_path(script,run_name='__main__')")
        arguments = [arg for arg in sys.argv[1:] if arg != "--temporary-playwright"]
        result = subprocess.run([sys.executable, "-I", "-c", bootstrap, str(target),
                                 str(Path(__file__).resolve()), *arguments])
        return result.returncode


def find_edge(override):
    if override:
        candidate = Path(override)
        if candidate.is_file():
            return candidate
        raise SystemExit("Specified browser binary does not exist.")
    for variable in ("ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"):
        base = os.environ.get(variable)
        if base:
            candidate = Path(base) / "Microsoft/Edge/Application/msedge.exe"
            if candidate.is_file():
                return candidate
    raise SystemExit("Pass an installed Edge or Chromium executable with --edge.")


def get_json(url, timeout=3):
    with LOOPBACK.open(url, timeout=timeout) as response:
        return json.load(response)


def expected_model(root, requested):
    # A portable directory can have a different default and different weights
    # from the checkout running this test. Read the tested launcher's settings.
    sys.path.insert(0, str(root))
    try:
        config = runpy.run_path(str(root / "launch.py"))
    finally:
        sys.path.pop(0)
    if "LAPTOP_MODELS" in config:
        key = config["laptop_model_key"](requested)
        if key not in config["LAPTOP_MODELS"]:
            raise ValueError(f"Unknown laptop model {key!r} for {root}.")
        model = config["LAPTOP_MODELS"][key]
        return model.alias, model.port, model.sha256, ["--laptop-model", key] if requested else []
    if requested not in (None, "1.5b"):
        raise ValueError(f"This older portable launcher only supports the 1.5b model, not {requested!r}.")
    return "skynet-local", config["ENGINE_PORT"], config["MODEL_HASH"], []


def stop_test_launcher(process):
    if process.poll() is not None:
        return
    # A portable copy may start its own llama-server. Terminate only the test
    # launcher's children. An already-running model is outside this tree.
    if os.name == "nt":
        subprocess.run(["taskkill", "/PID", str(process.pid), "/T", "/F"],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15)
    else:
        try:
            os.killpg(process.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
    try:
        process.wait(timeout=10)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()


@contextmanager
def launch(root, temp_dir, laptop_model=None):
    alias, engine_port, expected_hash, model_args = expected_model(root, laptop_model)
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    base = f"http://127.0.0.1:{port}"
    log = temp_dir / "launcher.log"
    embedded = root / ".runtime" / "python" / "python.exe"
    # Start.cmd uses runpy so the Windows embeddable runtime sees the project.
    launcher = ([str(embedded), "-u", "-c",
                 "import runpy,sys; sys.path.insert(0,'.'); runpy.run_path('launch.py',run_name='__main__')"]
                if embedded.is_file() else [sys.executable, "-u", "launch.py"])
    with log.open("w", encoding="utf-8") as stream:
        process = subprocess.Popen([*launcher, "--port", str(port), "--db",
                                    str(temp_dir / "visitors.sqlite3"), *model_args], cwd=root, start_new_session=os.name != "nt",
                                   stdout=stream, stderr=subprocess.STDOUT)
        try:
            until = time.monotonic() + 105
            while time.monotonic() < until:
                if process.poll() is not None:
                    raise RuntimeError("launch.py stopped: " + log.read_text(encoding="utf-8", errors="replace")[-500:])
                try:
                    health = get_json(base + "/api/health")
                    break
                except OSError:
                    time.sleep(.25)
            else:
                raise RuntimeError("The ordinary launch.py entry point did not become ready.")
            with open(log, encoding="utf-8", errors="replace") as current_log:
                if "language=local" not in current_log.read():
                    raise RuntimeError(f"The app started in rules-only mode. Prepare or start {alias} before running.")
            if not health.get("ocr_ready"):
                raise RuntimeError("Browser OCR assets are missing. Run prepare_ocr.py in the tested copy.")
            engine_url = f"http://127.0.0.1:{engine_port}"
            entries = get_json(engine_url + "/v1/models")["data"]
            entry = next((m for m in entries if m.get("id") == alias), None)
            if entry is None:
                raise RuntimeError(f"Port {engine_port} is not serving the expected model {alias}.")
            model_path = Path(get_json(engine_url + "/props").get("model_path", ""))
            if not model_path.is_absolute() or not model_path.is_file() or sha256(model_path) != expected_hash:
                raise RuntimeError(f"The weights served as {alias} could not be verified against the tested launcher.")
            meta = entry.get("meta", {})
            yield base, {"id": alias, "parameters": meta.get("n_params"), "quantization": meta.get("ftype"),
                         "sha256": expected_hash, "mode": "local", "proof": "launcher output and SHA-256 of served GGUF"}
        finally:
            stop_test_launcher(process)


def clean(text):
    return " ".join(text.replace("\xa0", " ").replace("\u202f", " ").split())


def matches(text, expressions):
    for expression in expressions:
        if not re.search(expression, clean(text), flags=re.IGNORECASE):
            raise AssertionError(f"Expected /{expression}/. Page showed: {clean(text)[:550]}")


class Visitor:
    def __init__(self, context, base):
        self.context = context
        self.base = base
        self.page = context.new_page()
        self.scope = self.page
        self.in_chat = False
        self.events = []
        self.traces = []
        self.external = []
        self.faults = []
        self.context.route("**/*", self.guard)
        self.page.on("pageerror", lambda error: self.faults.append(str(error)))
        self.page.set_default_timeout(8000)

    def guard(self, route):
        url = route.request.url
        if url.startswith((self.base + "/", "data:", "blob:")):
            route.continue_()
        else:
            self.external.append(urlsplit(url).netloc)
            route.abort()

    def widget(self):
        self.page.locator("sky-mascot-widget .launcher").click()
        self.scope = self.page.frame_locator("sky-mascot-widget iframe")
        self.scope.locator("#mode",has_text="На связи").wait_for()
        self.in_chat = True

    def ready(self):
        if self.in_chat:
            self.scope.locator('#customer:not([aria-busy="true"])').wait_for(state="attached", timeout=75000)

    def button(self, label):
        if self.in_chat:
            extra = self.scope.locator(".more-addresses:not([open])")
            if extra.count() and extra.get_by_text(label, exact=True).count():
                extra.locator("summary").click()
        self.scope.get_by_role("button", name=label, exact=True).click()
        self.ready()
        if not self.in_chat and label == "Подтвердить и отправить заявку":
            self.page.locator(".sky-form-status",has_text="принята").wait_for()

    def summary(self):
        self.scope.get_by_role("button", name="Мой подбор", exact=True).click()

    def ask(self, wording):
        self.scope.get_by_role("textbox", name="Сообщение помощнику").fill(wording)
        responses = self.scope.locator("#messages .bubble:not(.user)")
        before = responses.count()
        self.scope.get_by_role("button", name="Отправить сообщение").click()
        responses.nth(before).wait_for(timeout=75000)
        self.ready()
        answer = clean(responses.last.inner_text())
        self.summary()
        trace = self.scope.locator('[data-disclosure="trace"]')
        if trace.count():
            if trace.get_attribute("open") is None:
                trace.locator("summary").click()
            self.traces.append(clean(trace.locator("p").first.inner_text()))
        self.scope.get_by_role("button", name="Диалог", exact=True).click()
        return answer

    def answer(self, *parts):
        observed = clean(self.scope.locator("#messages .bubble:not(.user)").last.inner_text())
        matches(observed, parts)
        return observed

    def source(self, hostname):
        links = self.scope.locator("#messages .bubble:not(.user)").last.locator("a[href]")
        found = [link.get_attribute("href") for link in links.all() if link.is_visible()]
        if not any(urlsplit(link).hostname == hostname for link in found):
            raise AssertionError(f"Expected a visible {hostname} source. Found {found}.")
        return found

    def unfold(self, key):
        details = self.scope.locator(f'details[data-disclosure="{key}"]')
        if details.get_attribute("open") is None:
            details.locator("summary").click()

    def offer(self, name):
        self.scope.locator("button.choice").filter(has=self.scope.get_by_text(name, exact=True)).click()
        self.ready()

    def select(self, label, value):
        self.scope.get_by_label(label, exact=True).select_option(str(value))

    def form(self):
        self.summary()
        self.scope.get_by_role("link",name=re.compile("Посмотреть заполненную форму")).click()
        self.scope = self.page
        self.in_chat = False
        self.page.locator("#sky-application").wait_for()

    def field(self, label, expression):
        element = self.page.get_by_label(label, exact=True)
        element.wait_for()
        observed = element.input_value()
        matches(observed, [expression])
        return observed

    def missing_field(self, label):
        if self.page.get_by_label(label,exact=True).count():
            raise AssertionError(f"Unexpected form field {label}")

    def reload(self):
        self.page.reload(wait_until="load")

    def visible(self, expression):
        observed = clean(self.scope.locator("#summary-content").inner_text())
        matches(observed,[expression])
        return observed[:700]

    def absent(self, selector):
        if any(el.is_visible() for el in self.scope.locator(selector).all()):
            raise AssertionError(f"Unexpected visible control {selector}")

    def inspect_tickets(self):
        status = self.context.new_page()
        try:
            status.goto(self.base + "/status")
            status.locator("#orders-list .order-card").first.wait_for(timeout=8000)
            cards = status.locator("#orders-list .order-card:not(.empty-order)")
            text = clean(status.locator("#orders-list").inner_text())
            return {"count": cards.count(), "screen": text[:700]}
        finally:
            status.close()

    def tickets(self, expected, *parts):
        observation = self.inspect_tickets()
        if observation["count"] != expected:
            raise AssertionError(f"Expected {expected} tickets, observed {observation}")
        matches(observation["screen"],parts)
        return observation

    def photo_example(self):
        self.scope.locator("#photo-details summary").click()
        self.scope.get_by_role("button",name="Пример наклейки",exact=True).click()
        self.scope.get_by_role("button",name="Прочитать модель",exact=True).click()
        accept = self.scope.get_by_role("button",name=re.compile("Подтвердить .*C64"))
        accept.wait_for(timeout=45000)
        text = accept.inner_text()
        accept.click()
        self.ready()
        return text

    def site_terms(self, *parts):
        controls = self.page.get_by_role("button", name=re.compile(r"^инфо$|абонемент", re.IGNORECASE))
        button = next((control for control in controls.all() if control.is_visible()), None)
        if button is None:
            raise AssertionError("No accessible button for tariff conditions on the public tariff card.")
        button.click()
        dialog = self.page.get_by_role("dialog")
        text = clean(dialog.inner_text())
        matches(text,parts)
        dialog.get_by_role("button",name="Закрыть",exact=True).click()
        return text

    def snapshot(self):
        try:
            selector = "#customer" if self.in_chat else "body"
            return clean(self.scope.locator(selector).inner_text(timeout=2000))[-1250:]
        except Exception:
            return ""

    def failure_context(self):
        """Record the commercial consequence visible to the visitor, even if a step failed early."""
        context = {"visible_screen": self.snapshot()}
        try:
            if self.in_chat:
                options = self.scope.locator('details[data-disclosure="offers"][open] button.choice strong')
                context["visible_offer_names"] = [item.inner_text() for item in options.all() if item.is_visible()]
            else:
                inputs = self.page.locator("#sky-application label:has(input[readonly])")
                context["form"] = {label.inner_text(): label.locator("input").input_value()
                                   for label in inputs.all() if label.is_visible()}
            context["tickets"] = self.inspect_tickets()
        except Exception as error:
            context["diagnostic_error"] = str(error).split("Call log:")[0].strip()[:220]
        return context

    def run(self, case):
        started = time.monotonic()
        failure = None
        step_number = 0
        try:
            self.page.goto(self.base + case.get("start", "/site/"), wait_until="domcontentloaded")
            if not case.get("start"):
                self.widget()
            for step_number, step in enumerate(case["steps"], 1):
                self.events.append({"step":step_number,"action":step})
                observation = getattr(self,step[0])(*step[1:])
                if observation is not None:
                    self.events[-1]["observed"] = observation
            if self.external or self.faults:
                raise AssertionError(f"Browser faults or unexpected hosts: {self.faults} {self.external}")
        except Exception as error:
            failure = {"step":step_number,"message":str(error).split("Call log:")[0].strip()[:650],
                       **self.failure_context()}
        return {"id":case["id"],"passed":failure is None,"seconds":round(time.monotonic()-started,2),
                "observations":self.events,"language_traces":self.traces,"external_hosts":self.external,
                "page_errors":self.faults,"failure":failure}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--temporary-playwright", action="store_true")
    parser.add_argument("--edge", help="Installed Edge or Chromium executable")
    parser.add_argument("--app-dir", "--app-root", type=Path, default=ROOT, help="Clean repository or prepared portable directory to launch")
    parser.add_argument("--laptop-model", help="Model key accepted by the tested launcher (default: its ordinary launch)")
    parser.add_argument("--suite", type=Path, default=SUITE)
    parser.add_argument("--layout", choices=("mixed","phone","desktop"), default="mixed",
                        help="Viewport coverage. The baseline and main replay use the same alternating mixed layout.")
    parser.add_argument("--output", type=Path, required=True, help="New result file, preserving any previous run")
    args = parser.parse_args()
    if args.output.exists():
        raise SystemExit("Choose a new --output path to preserve the earlier run.")
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        if args.temporary_playwright:
            return replay_with_temporary_driver()
        raise SystemExit("Use --temporary-playwright to install the browser driver only in this run's temporary folder.")
    app_dir = args.app_dir.resolve()
    fixture = json.loads(args.suite.read_text(encoding="utf-8"))
    cases = fixture["cases"]
    canonical = json.dumps(fixture, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()
    output = {"suite_sha256":sha256(args.suite),"canonical_suite_sha256":hashlib.sha256(canonical).hexdigest(),
              "runner_sha256":sha256(Path(__file__)),"application":portable_fingerprint(app_dir),
              "started_utc":datetime.now(timezone.utc).isoformat(timespec="seconds"),
              "human_participants":0,"layout":args.layout,
              "channel":"Edge UI; synthetic customer scripts; independent browser contexts",
              "results":[]}
    with tempfile.TemporaryDirectory(prefix="skynet-visitors-") as scratch:
        temp_dir = Path(scratch)
        edge = find_edge(args.edge)
        with launch(app_dir,temp_dir,args.laptop_model) as (url,model), sync_playwright() as p:
            output["model"] = model
            browser = p.chromium.launch(executable_path=str(edge),headless=True)
            output["browser_version"] = browser.version
            try:
                for index,case in enumerate(cases):
                    phone = args.layout=="phone" or (args.layout=="mixed" and index%2==0)
                    width,height = (390,844) if phone else (1440,900)
                    context=browser.new_context(viewport={"width":width,"height":height},locale="ru-RU")
                    try:
                        result=Visitor(context,url).run(case)
                        result["viewport"]=[width,height]
                        output["results"].append(result)
                        output["passed"]=sum(r["passed"] for r in output["results"])
                        output["completed"]=len(output["results"])
                        output["total"]=len(cases)
                        args.output.parent.mkdir(parents=True,exist_ok=True)
                        draft=args.output.with_suffix(".partial")
                        draft.write_text(json.dumps(output,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
                        draft.replace(args.output)
                        issue = result["failure"]["message"][:140] if result["failure"] else ""
                        print(case["id"], "PASS" if result["passed"] else "FAIL",issue,flush=True)
                    finally:
                        context.close()
            finally:
                browser.close()
    return 0 if output["passed"]==len(cases) else 1


if __name__ == "__main__":
    raise SystemExit(main())
