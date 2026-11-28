"""Build the standalone jury site. Run python delivery/browser/build.py [--out DIRECTORY]."""
import argparse
import base64
import hashlib
import io
import json
from pathlib import Path
import re
import shutil
import tarfile
import urllib.request
from urllib.parse import quote
import zipfile
import subprocess
import sys
from semantic.package_assets import stage_semantic

here = Path(__file__).resolve().parent
source = here.parents[1]
default_out = source / ".runtime" / "browser-site"
args = argparse.ArgumentParser(description=__doc__)
args.add_argument("--out", type=Path, default=default_out, help="directory served as the web root")
args.add_argument("--base-path", default="/", help="public URL path of this build, e.g. /sky-signal/")
args.add_argument("--project-pages", action="store_true", help="publish the team app with an embedded view of the existing jury site")
opts = args.parse_args()
if not re.fullmatch(r"/(?:[a-zA-Z0-9_-]+/)*", opts.base_path):
    args.error("Use an absolute directory path such as / or /sky-signal/.")
mount = opts.base_path.rstrip("/")
dist = opts.out.resolve()
if dist == source or dist in source.parents or (dist.is_relative_to(source) and source / ".runtime" not in dist.parents):
    args.error("Use a dedicated directory outside the checkout or under .runtime/.")
if dist.exists() and any(dist.iterdir()) and not (dist / "runtime" / "rules.zip").is_file():
    args.error("The output contains other files. Choose an empty directory or a previous browser build.")
if opts.project_pages and any((dist / item).exists() for item in ("static/brandsite", ".openai", "static/site.js")):
    args.error("Build the team-only site in a fresh output directory.")
ocr = source / ".runtime" / "ocr"
subprocess.run([sys.executable, str(source / "prepare_ocr.py")], check=True)
runtime = dist / "runtime"
runtime.mkdir(parents=True, exist_ok=True)


def download(url):
    with urllib.request.urlopen(url, timeout=60) as response:
        return response.read()


core_files = ("pyodide.js", "pyodide.asm.js", "pyodide.asm.wasm", "python_stdlib.zip", "pyodide-lock.json")
if not all((runtime / name).is_file() for name in core_files):
    package = download("https://registry.npmjs.org/pyodide/-/pyodide-0.27.7.tgz")
    integrity = "RUSVJlhQdfWfgO9hVHCiXoG+nVZQRS5D9FzgpLJ/VcgGBLSAKoPL8kTiOikxbHQm1kRISeWUBdulEgO26qpSRA=="
    if base64.b64encode(hashlib.sha512(package).digest()).decode() != integrity:
        raise ValueError("Pyodide npm integrity mismatch")
    with tarfile.open(fileobj=io.BytesIO(package), mode="r:gz") as tar:
        for name in core_files:
            (runtime / name).write_bytes(tar.extractfile("package/" + name).read())

licenses = {
    "PYODIDE-LICENSE.txt": "https://raw.githubusercontent.com/pyodide/pyodide/0.27.7/LICENSE",
    "CPYTHON-LICENSE.txt": "https://raw.githubusercontent.com/python/cpython/v3.12.7/LICENSE",
    "EMSCRIPTEN-LICENSE.txt": "https://raw.githubusercontent.com/emscripten-core/emscripten/3.1.58/LICENSE",
}
for name, url in licenses.items():
    if not (runtime / name).exists():
        (runtime / name).write_bytes(download(url))

lock = json.loads((runtime / "pyodide-lock.json").read_text(encoding="utf-8"))
entry = lock["packages"]["sqlite3"]
wheel = runtime / entry["file_name"]
if not wheel.exists():
    wheel.write_bytes(download("https://cdn.jsdelivr.net/pyodide/v0.27.7/full/" + wheel.name))
if hashlib.sha256(wheel.read_bytes()).hexdigest() != entry["sha256"]:
    raise ValueError("Pyodide SQLite integrity mismatch")

with zipfile.ZipFile(runtime / "rules.zip", "w", compression=zipfile.ZIP_DEFLATED) as archive:
    for name in ("server.py", "domain.py", "device_text.py", "billing.py", "knowledge.py", "language.py",
                 "budget.py", "evidence.py", "grounding.py", "installation.py", "casework.py", "order_edits.py", "self_check.py",
                 "optics.py", "site_routes.py", "transfer.py", "product_facts.py", "catalog.json", "support_passages.json",
                 "rag-data/catalog.json"):
        archive.write(source / name, name)
    archive.write(here / "browser_runtime.py", "browser_runtime.py")

shutil.copy2(here / "worker.js", runtime / "worker.js")
shutil.copy2(here / "client.js", runtime / "client.js")
shutil.copy2(here / "offline-control.js", runtime / "offline-control.js")
for name in ("consultation.mjs", "lexicon.mjs"):
    shutil.copy2(here.parent / "cloud" / name, runtime / name)
static = source / "static"
dst = dist / "static"
dst.mkdir(exist_ok=True)
static_files = ("brand.woff2", "demo-label.png", "demo-unreadable.png", "Inter-OFL.txt", "photo.js",
                "quality.css", "quality.js", "quality-results.json", "styles.css", "voice.js", "sky.webp")
if not opts.project_pages:
    static_files += ("site-embed.css", "site.css", "site.js")
for name in static_files:
    shutil.copy2(static / name, dst / name)
if opts.project_pages:
    shutil.copy2(here / "pages-entry.js", dst / "pages-entry.js")
else:
    shutil.copytree(static / "brandsite" / "assets", dst / "brandsite" / "assets", dirs_exist_ok=True)
    shutil.copy2(static / "brandsite" / "skai.webp", dst / "brandsite" / "skai.webp")
shutil.copy2(static / "sky.webp", dist / "favicon.ico")
ocr_files = ("eng.traineddata.gz", "tesseract-core-lstm.wasm.js", "tesseract-core-simd-lstm.wasm.js",
             "tesseract.min.js", "worker.min.js", "TesseractCore-LICENSE.txt", "TesseractJS-LICENSE.txt")
for name in ocr_files:
    (dist / "ocr-assets").mkdir(exist_ok=True)
    shutil.copy2(ocr / name, dist / "ocr-assets" / name)
for name in ("worker.min.js.LICENSE.txt", "tesseract.min.js.LICENSE.txt", "OCR-data-and-Leptonica.txt", "Rubik-OFL.txt"):
    shutil.copy2(source / "delivery" / "notices" / name, dist / "ocr-assets" / name)

site = static / "site.html"
index = static / "index.html"
pages = {"/assistant/": index, "/operator/": index, "/status/": index, "/quality/": static / "quality.html"}
entry_page = here / "pages-entry.html"
stand_url = "https://sky-signal-1hp.alsimbaevkarim.chatgpt.site"
if opts.project_pages:
    for path in ("/", "/site/", "/site/order/", "/site/internet/tarify/"):
        pages[path] = entry_page
else:
    pages.update({"/": site, "/site/": site})
    catalogue = json.loads((static / "brandsite" / "pages.json").read_text(encoding="utf-8"))["pages"]
    pages.update({"/site" + path: static / file for path, file in catalogue.items()})

def write(path, content):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")

# Only paths belonging to the static release move with its mount. The browser
# intercepts /api locally, and the embedded Python filesystem still lives at /app.
public_paths = re.compile(r"""(?<![\w./-])/(?=(?:static|runtime|site|assistant|operator|status|quality|ocr-assets|favicon\.ico|service-worker\.js)(?:[/#?'"\s)]|$))""")

def mounted(text):
    return public_paths.sub(mount + "/", text) if mount else text

if not opts.project_pages:
    widget = (static / "widget.js").read_text(encoding="utf-8")
    widget = widget.replace("new URL('/?embed=1'", "new URL('/assistant/?embed=1'").replace("location.pathname!=='/'", "location.pathname!=='/assistant/'")
    write(dst / "widget.js", widget)
app = (static / "app.js").read_text(encoding="utf-8").replace('"На связи"', '"В браузере · правила и справочник"')
app = app.replace("Сервер пересчитывает сумму и передаёт её оператору после подтверждения.",
                  "Браузер пересчитывает сумму и сохраняет подтверждённую учебную заявку в этой вкладке.")
if opts.project_pages:
    app = app.replace('form.href = "/site/order/"', 'form.href = "#summary-card"')
    app = app.replace("Посмотреть заполненную форму на сайте →", "Посмотреть условия заявки →")
write(dst / "app.js", app)
head = ('<meta name="referrer" content="no-referrer">'
        '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'; script-src \'self\' \'wasm-unsafe-eval\'; '
        'style-src \'self\' \'unsafe-inline\'; img-src \'self\' blob: data:; font-src \'self\' data:; '
        'connect-src \'self\' blob: https://sky-signal-consult.alsimbaevkarim.chatgpt.site; worker-src \'self\' blob:; frame-src \'self\'; form-action \'none\'; object-src \'none\'; base-uri \'none\'">'
        '<script src="/runtime/client.js"></script>')
page_assets = []
for path, original in pages.items():
    html = original.read_text(encoding="utf-8").replace("<head>", "<head>" + head, 1)
    if original == entry_page:
        html = html.replace("frame-src 'self';", f"frame-src 'self' {stand_url};")
        html = html.replace('<script src="/runtime/client.js"></script>', '')
        html = html.replace("__SITE_URL__", stand_url + path)
    elif original == index:
        if opts.project_pages:
            html = html.replace("/static/brandsite/skai.webp", "/static/sky.webp")
        html = html.replace('id="nav-chat" href="/"', 'id="nav-chat" href="/assistant/"')
        html = html.replace('<p class="data-note">Учебный стенд. Используйте вымышленные данные.</p>',
                            '<details class="demo-details"><summary>Демо · используйте вымышленные данные</summary>'
                            '<p>Скай может передать облачной модели слова из словаря консультации. Фото, адрес дома и заявка '
                            'обрабатываются на вашем устройстве. Не вводите имя или телефон.</p></details>')
    elif original == static / "quality.html":
        html = html.replace("</head>", '<script src="/runtime/offline-control.js" defer></script></head>', 1)
        html = html.replace('<h2 class="saved-title">', '''<section class="live-check" aria-labelledby="offline-title">
      <h2 id="offline-title">Показ без интернета</h2>
      <p>Один раз сохраните сайт на этом устройстве, пока есть сеть. Когда подготовка завершится, можно отключить интернет, открыть сайт снова и пройти подбор с фотографией и заявкой.</p>
      <button type="button" id="save-offline">Сохранить для показа без интернета</button>
      <progress id="offline-progress" hidden aria-label="Подготовка сайта"></progress>
      <p id="offline-status" role="status"></p>
    </section><h2 class="saved-title">''', 1)
    else:
        html = html.replace("официальный сайт · демо", "учебная копия сайта")
        pos = html.index(">", html.index("<body")) + 1
        html = html[:pos] + ('<div style="text-align:center;background:#213322;color:white;padding:5px 12px;font:14px/1.35 Arial,sans-serif">'
                            'Учебный сайт · Только вымышленные данные'
                            '</div>') + html[pos:]
    if mount:
        html = mounted(html).replace('href="/"', f'href="{mount}/"')
        if 'rel="icon"' not in html:
            html = html.replace("</head>", f'<link rel="icon" href="{mount}/favicon.ico"></head>', 1)
    # A hosting provider may add script tags to HTML. A marker identifies the
    # exact built page even when a directory fallback returns a different HTML.
    marker = hashlib.sha256(html.encode("utf-8")).hexdigest()
    html = html.replace("<head>", f'<head><meta name="sky-page-build" content="{marker}">', 1)
    document = dist / path.strip("/") / "index.html"
    write(document, html)
    page_assets.append({"url": mount + quote(path, safe="/()"), "bytes": document.stat().st_size, "page": marker})

# Enumerate build inputs explicitly. An output folder could also contain a
# developer's notes, a previous release, or provider-specific metadata.
assets = [runtime / name for name in (*core_files, wheel.name, "rules.zip", "worker.js", "client.js", "offline-control.js", "consultation.mjs", "lexicon.mjs")]
assets.extend(dst / name for name in (*static_files, "app.js"))
if opts.project_pages:
    assets.append(dst / "pages-entry.js")
else:
    assets.extend((dst / "widget.js", dst / "brandsite/skai.webp"))
assets.extend(dist / "ocr-assets" / name for name in ocr_files)
assets.extend(stage_semantic(runtime / "semantic", source / ".runtime/semantic-assets"))
assets.append(dist / "favicon.ico")
if not opts.project_pages:
    assets.extend(dst / path.relative_to(static) for path in (static / "brandsite/assets").rglob("*") if path.is_file())
download_mb = round((sum(asset.stat().st_size for asset in assets) + sum(page["bytes"] for page in page_assets)) / 1_000_000)
control = (here / "offline-control.js").read_text(encoding="utf-8")
if mount:
    app_files = [runtime / "worker.js", runtime / "client.js",
                 *(file for file in (dst / name for name in ("app.js", "site.js", "widget.js", "photo.js", "quality.js")) if file.exists()),
                 *dst.rglob("*.css")]
    for file in app_files:
        before = file.read_text(encoding="utf-8")
        after = mounted(before)
        if file == dst / "app.js":
            after = after.replace('link.href = "/"', f'link.href = "{mount}/"')
        elif file == runtime / "client.js":
            after = after.replace('"skynet-jury-session-v1"', f'"skynet-jury-session-v1:{mount}"')
        if after != before:
            write(file, after)
write(runtime / "offline-control.js", mounted(control).replace("__DOWNLOAD_MB__", str(download_mb)))
manifest = list(page_assets)
for asset in assets:
    with asset.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    manifest.append({"url": mount + "/" + quote(asset.relative_to(dist).as_posix(), safe="/()"), "bytes": asset.stat().st_size, "sha256": digest})
manifest.sort(key=lambda item: item["url"])
if len({item["url"] for item in manifest}) != len(manifest):
    raise ValueError("An offline asset has more than one entry.")
encoded = json.dumps(manifest, ensure_ascii=True, separators=(",", ":")).encode("ascii")
(runtime / "offline-manifest.json").write_bytes(encoded)
service = (here / "service-worker.js").read_text(encoding="utf-8")
if mount:
    service = mounted(service).replace("sky:offline:", f"sky:offline:{mount}:")
    service = service.replace('"/.sky-offline-active"', f'"{mount}/.sky-offline-active"')
    service = service.replace('"sky-offline-prepare"', f'"sky-offline-prepare:{mount}"')
write(dist / "service-worker.js", service.replace("__MANIFEST_DIGEST__", hashlib.sha256(encoded).hexdigest()))
print(f"Browser release: {sum(p.stat().st_size for p in dist.rglob('*') if p.is_file()) / 1_000_000:.1f} MB")
