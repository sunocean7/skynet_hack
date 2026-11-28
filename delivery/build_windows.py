"""Build a self-contained demo archive from a prepared Windows checkout.

    python delivery/build_windows.py --output ../SkyNet-Signal-Windows-x64.zip

This command does not download, install or launch anything. It admits runtime
source dependencies and specific vendor files, never working databases or logs.
"""

import argparse
import ast
from datetime import datetime
import gzip
import hashlib
import json
from pathlib import Path
import shutil
import sys
import tempfile
import zipfile


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from launch import DEFAULT_LAPTOP_MODEL, LAPTOP_MODELS, LAPTOP_MODEL_MARKER


RUNTIME = ROOT / ".runtime"
NOTICES = ROOT / "delivery" / "notices"
PREFIX = "SkyNet-Signal/"
MODEL_LICENSES = {
    "1.5b": ("989aa7980e4cf806f80c7fef2b1adb7bc71aa306", "Qwen-and-Apache-fonts.txt"),
    "2b": ("15852e8c16360a2fea060d615a32b45270f8a8fc", "Qwen-3.5-Apache.txt"),
    "4b-2507": ("cdbee75f17c01a7cc42f958dc650907174af0554", "Qwen-and-Apache-fonts.txt"),
    "4b": ("851bf6e806efd8d0a36b00ddf55e13ccb7b8cd0a", "Qwen-3.5-Apache.txt"),
}
NATIVE_ENGINES = {
    "avx2": ("bin", "6b3a2cd4f45b4cd4b40fac31c852432049d500e277c90ab051ff9087b23c1893"),
    "sse2": ("compat", "b7316076f0ca74a26cf9f1adbb8083e2515d34855308802b53b63db570c52486"),
}
UPSTREAM_ARCHIVE = "llama-b12816-bin-win-cpu-x64.zip"
UPSTREAM_DIGEST = "fa45b73943826569f2669186d6a09d9fc52bb63d4dc52631a76b64f9eede0a08"
CORE_DLLS = ("llama-server.exe", "llama-server-impl.dll", "llama-common.dll", "llama.dll",
             "mtmd.dll", "ggml.dll", "ggml-base.dll", "libomp.dll")
STATIC_EXTENSIONS = {".css", ".js", ".html", ".json", ".svg", ".jpg", ".jpeg", ".png", ".gif",
                     ".webp", ".avif", ".woff", ".woff2", ".ttf", ".ico", ".txt"}
ALREADY_COMPRESSED = {".jpg", ".jpeg", ".png", ".gif", ".webp", ".avif", ".woff", ".woff2", ".zip", ".gz", ".gguf"}
OCR_NAMES = {"eng.traineddata.gz", "tesseract-core-lstm.wasm.js", "tesseract-core-simd-lstm.wasm.js",
             "tesseract.min.js", "worker.min.js", "TesseractJS-LICENSE.txt", "TesseractCore-LICENSE.txt"}
READ_FIRST = """Скай — помощник для подбора домашнего интернета
SkyNet Signal · Команда #1HP

1. Распакуйте папку SkyNet-Signal из ZIP в обычную доступную для записи папку.
2. Дважды щёлкните Start.cmd. Дождитесь строки language=local и открытия сайта в браузере.
3. Нажмите «Помощник Sky» внизу слева. Начните с учебного адреса. Используйте вымышленные данные.
4. Для остановки вернитесь в окно запуска и нажмите Ctrl+C.

В архиве уже есть Python, локальная {model}, CPU-движок и распознавание наклейки.
Графический ускоритель, учётная запись и API-ключи для обычного запуска не требуются.
Система: Windows 10/11 x64, современный браузер (проверено в Microsoft Edge),
свободное место для распаковки — около {size_gb} ГБ. Для модели и браузера
также нужна свободная оперативная память.
{engine_note}
При первом запуске в .runtime автоматически создаётся пустая учебная база заявок.

Стартовый адрес — http://127.0.0.1:8796/site. Если порт занят другой версией, верный
адрес напечатает программа. На этом же порту /status показывает обращения гостя,
/operator — учебную очередь оператора, /quality — результаты испытаний.

Запуск на двух выбранных локальных портах:
Start.cmd --port 8798 --engine-port 18880

Сценарий на одну минуту. Учебная, 10, корпус 1. Большие загрузки. С роутером
Archer C54 порт ограничит скорость до 100 Мбит/с. В раскрывающемся блоке для
фото выберите учебную наклейку и подтвердите распознанный C64. Откройте
заполненную форму и отправьте её, если согласны. В заявке появится номер.

Состав и лицензии — в licenses/COMPONENTS.txt. Условия тарифа — на локальных
страницах стенда; по отдельно обозначенным ссылкам открываются внешние источники.
"""


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def application_modules():
    modules = {}
    pending = [ROOT / "launch.py"]
    while pending:
        file = pending.pop()
        if file.name in modules:
            continue
        modules[file.name] = file
        for node in ast.walk(ast.parse(file.read_text(encoding="utf-8"))):
            if isinstance(node, ast.ImportFrom):
                names = [node.module or ""]
            elif isinstance(node, ast.Import):
                names = [item.name for item in node.names]
            else:
                continue
            for name in names:
                candidate = ROOT / (name.split(".")[0] + ".py")
                if candidate.is_file():
                    pending.append(candidate)
    return modules


def upstream_engine_files(runtime):
    items = {}
    binary_folder = runtime / "llama" / "bin"
    package = runtime / "llama" / UPSTREAM_ARCHIVE
    if digest(package) != UPSTREAM_DIGEST:
        raise ValueError("The llama.cpp reference package failed its pinned hash.")
    with zipfile.ZipFile(package) as reference:
        variants = [n for n in reference.namelist() if n.startswith("ggml-cpu-") and n.endswith(".dll")]
        if not variants:
            raise ValueError("The reference package contains no Windows CPU backends.")
        for name in [*CORE_DLLS, *variants]:
            binary = binary_folder / name
            with reference.open(name) as member:
                if not binary.is_file() or digest(binary) != hashlib.file_digest(member, "sha256").hexdigest():
                    raise ValueError(f"Unexpected llama.cpp binary: {name}")
            items[".runtime/llama/bin/" + name] = binary
    return items


def vendor_files(engine, model, runtime):
    items = {}
    hashes = (NOTICES / "python-runtime.sha256").read_text(encoding="ascii")
    for line in hashes.splitlines():
        expected, name = line.split("  ", 1)
        file = runtime / "python" / name
        if not file.is_file() or digest(file) != expected:
            raise ValueError(f"Python runtime does not match its pinned distribution: {name}")
        items[".runtime/python/" + name] = file

    model_path = runtime / model.file.relative_to(RUNTIME)
    if not model_path.is_file() or digest(model_path) != model.sha256:
        raise ValueError(f"Missing or unexpected weights for {model.name}: {model_path}")
    items[model.file.relative_to(ROOT).as_posix()] = model_path
    if engine == "upstream":
        items.update(upstream_engine_files(runtime))
    else:
        for variant, (folder, expected) in NATIVE_ENGINES.items():
            binary = runtime / "llama" / "portable" / ("llama-server-" + variant + ".exe")
            if not binary.is_file() or digest(binary) != expected:
                raise ValueError(f"Missing or unexpected self-contained {variant} engine: {binary}")
            items[f".runtime/llama/{folder}/llama-server.exe"] = binary

    ocr = runtime / "ocr"
    manifest = json.loads((ocr / "manifest.json").read_text(encoding="utf-8"))
    if set(manifest) != OCR_NAMES:
        raise ValueError("The OCR manifest does not match the pinned browser engine.")
    hashes = {}
    for line in (NOTICES / "ocr-runtime.sha256").read_text("ascii").splitlines():
        expected, name = line.split("  ", 1)
        hashes[name] = expected
    for name, size in manifest.items():
        file = ocr / name
        if file.stat().st_size != size:
            raise ValueError("Incomplete OCR data: " + name)
        if name == "eng.traineddata.gz":
            with gzip.open(file, "rb") as data:
                valid = hashlib.file_digest(data, "sha256").hexdigest() == "7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2"
        else:
            valid = digest(file) == hashes[name]
        if not valid:
            raise ValueError("OCR component differs from the pinned upstream release: " + name)
        items[".runtime/ocr/" + name] = file
    items[".runtime/ocr/manifest.json"] = ocr / "manifest.json"
    return items


def inputs(engine, model_id, runtime):
    model = LAPTOP_MODELS[model_id]
    files = application_modules()
    files.update({name: ROOT / name for name in ("Start.cmd","catalog.json","support_passages.json","rag-data/catalog.json")})
    for file in sorted((ROOT / "static").rglob("*")):
        if not file.is_file():
            continue
        if file.suffix.lower() not in STATIC_EXTENSIONS or file.is_symlink():
            raise ValueError(f"Review the new static asset type before distributing it: {file.name}")
        files[file.relative_to(ROOT).as_posix()] = file
    files.update(vendor_files(engine, model, runtime))
    files[LAPTOP_MODEL_MARKER.relative_to(ROOT).as_posix()] = (model_id + "\n").encode("ascii")
    revision, model_license = MODEL_LICENSES[model_id]
    files["licenses/MODEL.txt"] = (
        f"{model.name} — Qwen Team, Alibaba Cloud\n"
        f"Apache License 2.0 — {model_license}\n"
        f"https://huggingface.co/Qwen/{model.name}/blob/{revision}/LICENSE\n"
        f"GGUF Q4_K_M: {model.url}\nSHA-256: {model.sha256}\n"
    ).encode("utf-8-sig")
    inactive_license = "LLVM-OpenMP.txt" if engine == "standalone" else "Windows-static-runtime.txt"
    for file in sorted(NOTICES.iterdir()):
        if file.name in {"python-runtime.sha256", "ocr-runtime.sha256", inactive_license}:
            continue
        if file.name == "Qwen-3.5-Apache.txt" and file.name != model_license:
            continue
        if not file.is_file() or file.suffix != ".txt":
            raise ValueError("Unexpected notice: " + file.name)
        folder = ".runtime/ocr/" if file.name.endswith(".js.LICENSE.txt") else "licenses/"
        files[folder + file.name] = file
    if "licenses/COMPONENTS.txt" not in files:
        raise ValueError("Missing third-party notices")
    return files


def add_member(package, name, source):
    info = zipfile.ZipInfo(PREFIX + name, datetime(2026,11,28).timetuple()[:6])
    info.external_attr = 0o100644 << 16
    info.compress_type = zipfile.ZIP_STORED if Path(name).suffix.lower() in ALREADY_COMPRESSED else zipfile.ZIP_DEFLATED
    if hasattr(info, "compress_level"):
        info.compress_level = 1
    else:
        info._compresslevel = 1   # The public spelling was added in Python 3.13.
    if isinstance(source, bytes):
        package.writestr(info, source)
        return
    info.file_size = source.stat().st_size
    with package.open(info, "w") as destination, source.open("rb") as stream:
        shutil.copyfileobj(stream, destination, length=1<<20)


def build(output, engine, model_id=DEFAULT_LAPTOP_MODEL, runtime=RUNTIME):
    if output.exists():
        raise FileExistsError(f"Choose a new path; existing archive preserved: {output}")
    output.parent.mkdir(parents=True, exist_ok=True)
    files = inputs(engine, model_id, runtime)
    engine_note = ("Для CPU-движка используется встроенная среда Windows UCRT. Процессоры с AVX2\n"
                   "обрабатывают текст быстрее. На старых x64 автоматически включается режим SSE2."
                   if engine == "standalone" else "Официальному CPU-движку требуется Microsoft Visual C++ Redistributable x64.")
    total_bytes = sum(len(source) if isinstance(source, bytes) else source.stat().st_size for source in files.values())
    size_gb = f"{total_bytes / 1_000_000_000:.1f}".replace(".", ",")
    read_first = READ_FIRST.format(engine_note=engine_note, model=LAPTOP_MODELS[model_id].name, size_gb=size_gb)
    files["ПРОЧИТАТЬ.txt"] = read_first.replace("\n","\r\n").encode("utf-8-sig")
    with tempfile.TemporaryDirectory(prefix=".skynet-build-",dir=output.parent) as temporary:
        candidate = Path(temporary) / "candidate.zip"
        with zipfile.ZipFile(candidate,"w",allowZip64=True) as package:
            for name,source in sorted(files.items()):
                add_member(package,name,source)
        with zipfile.ZipFile(candidate) as package:
            expected = {PREFIX + name for name in files}
            if set(package.namelist()) != expected or package.testzip() is not None:
                raise ValueError("Archive integrity check failed.")
        candidate.rename(output)
    print(f"{output} | {len(files)} files | {output.stat().st_size} bytes | SHA-256 {digest(output)}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output",type=Path,required=True)
    parser.add_argument("--engine", choices=("standalone", "upstream"), default="standalone")
    parser.add_argument("--laptop-model", choices=LAPTOP_MODELS, default=DEFAULT_LAPTOP_MODEL,
                        help="Bundle this laptop model and use it when Start.cmd is opened.")
    parser.add_argument("--runtime-dir", type=Path, default=RUNTIME,
                        help="Prepared .runtime directory containing the verified model, Python, engine and OCR.")
    args = parser.parse_args()
    build(args.output.resolve(), args.engine, args.laptop_model, args.runtime_dir.resolve())
