"""Build the standalone jury site. Run python delivery/browser/build.py [--out DIRECTORY]."""
import argparse
import base64
import hashlib
import io
import json
from pathlib import Path
import shutil
import tarfile
import urllib.request
import zipfile
import subprocess
import sys

here = Path(__file__).resolve().parent
source = here.parents[1]
default_out = source / ".runtime" / "browser-site"
args = argparse.ArgumentParser(description=__doc__)
args.add_argument("--out", type=Path, default=default_out, help="directory served as the web root")
opts = args.parse_args()
dist = opts.out.resolve()
if dist == source or dist in source.parents or (dist.is_relative_to(source) and not dist.is_relative_to(default_out)):
    args.error("Use a separate output directory outside the checkout, or the default .runtime/browser-site.")
if dist.exists() and any(dist.iterdir()) and not (dist / "runtime" / "rules.zip").is_file():
    args.error("The output contains other files. Choose an empty directory or a previous browser build.")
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
                 "budget.py", "evidence.py", "grounding.py", "installation.py", "casework.py", "self_check.py",
                 "optics.py", "site_routes.py", "transfer.py", "catalog.json", "support_passages.json"):
        archive.write(source / name, name)
    archive.write(here / "browser_runtime.py", "browser_runtime.py")

shutil.copy2(here / "worker.js", runtime / "worker.js")
shutil.copy2(here / "client.js", runtime / "client.js")
static = source / "static"
dst = dist / "static"
dst.mkdir(exist_ok=True)
for name in ("brand.woff2", "demo-label.png", "demo-unreadable.png", "Inter-OFL.txt", "photo.js",
             "site-embed.css", "site.css", "site.js", "styles.css", "voice.js", "sky.webp"):
    shutil.copy2(static / name, dst / name)
shutil.copytree(static / "brandsite" / "assets", dst / "brandsite" / "assets", dirs_exist_ok=True)
shutil.copy2(static / "brandsite" / "skai.webp", dst / "brandsite" / "skai.webp")
shutil.copy2(static / "brandsite" / "skai.webp", dist / "favicon.ico")
for name in ("eng.traineddata.gz", "tesseract-core-lstm.wasm.js", "tesseract-core-simd-lstm.wasm.js",
             "tesseract.min.js", "worker.min.js", "TesseractCore-LICENSE.txt", "TesseractJS-LICENSE.txt"):
    (dist / "ocr-assets").mkdir(exist_ok=True)
    shutil.copy2(ocr / name, dist / "ocr-assets" / name)
for name in ("worker.min.js.LICENSE.txt", "tesseract.min.js.LICENSE.txt", "OCR-data-and-Leptonica.txt", "Rubik-OFL.txt"):
    shutil.copy2(source / "delivery" / "notices" / name, dist / "ocr-assets" / name)

site = static / "site.html"
index = static / "index.html"
pages = json.loads((static / "brandsite" / "pages.json").read_text(encoding="utf-8"))["pages"]
pages = {"/": site, "/site/": site, "/assistant/": index, "/operator/": index, "/status/": index,
         **{"/site" + path: static / file for path, file in pages.items()}}

def write(path, content):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")

widget = (static / "widget.js").read_text(encoding="utf-8")
widget = widget.replace("new URL('/?embed=1'", "new URL('/assistant/?embed=1'").replace("location.pathname!=='/'", "location.pathname!=='/assistant/'")
write(dst / "widget.js", widget)
app = (static / "app.js").read_text(encoding="utf-8").replace('"На связи"', '"В браузере · правила и справочник"')
app = app.replace("Сервер пересчитывает сумму и передаёт её оператору после подтверждения.",
                  "Браузер пересчитывает сумму и сохраняет подтверждённую учебную заявку в этой вкладке.")
write(dst / "app.js", app)
head = ('<meta name="referrer" content="no-referrer">'
        '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'; script-src \'self\' \'wasm-unsafe-eval\'; '
        'style-src \'self\' \'unsafe-inline\'; img-src \'self\' blob: data:; font-src \'self\' data:; '
        'connect-src \'self\' blob:; worker-src \'self\' blob:; frame-src \'self\'; form-action \'none\'; object-src \'none\'; base-uri \'none\'">'
        '<script src="/runtime/client.js"></script>')
for path, original in pages.items():
    html = original.read_text(encoding="utf-8").replace("<head>", "<head>" + head, 1)
    html = html.replace('alt="Лис Скай"', 'alt="Скай, помощник по домашнему интернету"')
    if original == index:
        html = html.replace('id="nav-chat" href="/"', 'id="nav-chat" href="/assistant/"')
        html = html.replace('<div id="notice"', '<p style="margin:.45em 0;color:#30452a">Учебный подбор #1HP. Правила и справочник работают в браузере без Qwen. Заявки остаются в этой вкладке.</p><div id="notice"')
        html = html.replace('href="/quality" class="text-action">Как проверяли консультанта', 'href="/assistant/" class="text-action">Вернуться к подбору')
    else:
        html = html.replace("официальный сайт · демо", "учебная копия команды #1HP")
        pos = html.index(">", html.index("<body")) + 1
        html = html[:pos] + ('<div style="text-align:center;background:#213322;color:white;padding:5px 12px;font:14px/1.35 Arial,sans-serif">'
                            'Учебный сайт команды #1HP · Подбор в браузере · Только вымышленные адреса'
                            '</div>') + html[pos:]
    write(dist / path.strip("/") / "index.html", html)
print(f"Browser release: {sum(p.stat().st_size for p in dist.rglob('*') if p.is_file()) / 1_000_000:.1f} MB")
