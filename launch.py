"""Launch the local demo. Optional installation prepares Windows CPU inference."""

import argparse
from contextlib import ExitStack
import ctypes
import errno
import hashlib
import json
import os
from pathlib import Path
import platform
import secrets
import shutil
import subprocess
import tempfile
import time
import webbrowser
from urllib.error import URLError
from urllib.parse import urlsplit
from urllib.request import ProxyHandler, Request, build_opener, urlopen
from zipfile import ZipFile

from prepare_ocr import prepare as prepare_ocr
from language import _local_endpoint, _NoRedirect, local_headers
from server import make_server


ROOT = Path(__file__).resolve().parent
MODELS = ROOT / ".runtime" / "llama"
LLAMA = MODELS / "bin" / "llama-server.exe"
COMPAT_LLAMA = MODELS / "compat" / "llama-server.exe"
MODEL = MODELS / "model.gguf"
QUANT = "Qwen2.5-1.5B-Instruct-Q4_K_M.gguf"
MODEL_URL = "https://huggingface.co/bartowski/Qwen2.5-1.5B-Instruct-GGUF/resolve/9eadc66189c7641e1ddd226b8267a9119b2ce2d4/" + QUANT
MODEL_HASH = "1adf0b11065d8ad2e8123ea110d1ec956dab4ab038eab665614adba04b6c3370"
BUILD = "llama-b12816-bin-win-cpu-x64.zip"
BIN_URL = "https://github.com/ggml-org/llama.cpp/releases/download/b12816/" + BUILD
BIN_HASH = "fa45b73943826569f2669186d6a09d9fc52bb63d4dc52631a76b64f9eede0a08"
ENGINE_PORT = 18769
ENGINE_URL = f"http://127.0.0.1:{ENGINE_PORT}"
PILOT_MODEL_ID = "Qwen/Qwen3.8-27B"
PILOT_FILE = ROOT / ".runtime" / "qwen38" / "Qwen3.8-27B-Q4_K_M.gguf"
PILOT_URL = "https://huggingface.co/ggml-org/Qwen3.8-27B-GGUF/resolve/c1869413dece09109e55b7dcc2c77ef382b0d0bd/" + PILOT_FILE.name
PILOT_HASH = "d15d4b6de55f662ac40e867702d31afe738d032fa06b829b2b1a21a49d4a48ee"


def verified_download(url, dest, digest):
    if dest.is_file():
        with dest.open("rb") as existing:
            if hashlib.file_digest(existing, "sha256").hexdigest() == digest:
                return
    with tempfile.TemporaryDirectory(dir=dest.parent) as temp:
        partial = Path(temp) / "part"
        with urlopen(url, timeout=90) as response, partial.open("wb") as output:
            shutil.copyfileobj(response, output, 1024 * 1024)
        with partial.open("rb") as fetched:
            if hashlib.file_digest(fetched, "sha256").hexdigest() != digest:
                raise RuntimeError(f"Checksum mismatch for {dest.name}")
        os.replace(partial, dest)


def install_local():
    if platform.system() != "Windows" or platform.machine().lower() not in ("amd64", "x86_64"):
        raise SystemExit("The included CPU installer supports Windows x64. You can also point server.py at a separately installed local model.")
    MODELS.mkdir(parents=True, exist_ok=True)
    verified_download(MODEL_URL, MODEL, MODEL_HASH)
    archive = MODELS / BUILD
    verified_download(BIN_URL, archive, BIN_HASH)
    LLAMA.parent.mkdir(exist_ok=True)
    with ZipFile(archive) as package:
        for item in package.infolist():
            name = Path(item.filename).name
            if name.endswith(".dll") or name == LLAMA.name:
                dest = LLAMA.parent / name
                if dest.is_file() and dest.stat().st_size == item.file_size:
                    continue
                with package.open(item) as src, dest.open("wb") as dst:
                    shutil.copyfileobj(src, dst)
    print("Local Qwen ready.", flush=True)


def model_list_url(base):
    return _local_endpoint(base).removesuffix("/chat/completions") + "/models"


def available(base=ENGINE_URL, model_id="skynet-local"):
    try:
        opener = build_opener(ProxyHandler({}), _NoRedirect())
        request = Request(model_list_url(base), headers=local_headers())
        with opener.open(request, timeout=1) as response:
            data = json.load(response)
        return any(item.get("id") == model_id for item in data.get("data", []))
    except (URLError, OSError, ValueError):
        return False


def launch_id(args):
    """Identify a running copy without exposing its filesystem or database paths."""
    signature = hashlib.sha256()
    settings = [str(ROOT), str(args.db.resolve()), args.profile, args.rules, args.engine_port, args.model_url]
    signature.update(json.dumps(settings, ensure_ascii=False).encode("utf-8"))
    runtime = [PILOT_FILE] if args.profile == "skynet" else [LLAMA, COMPAT_LLAMA, MODEL]
    for path in [*runtime, ROOT / ".runtime" / "ocr" / "manifest.json"]:
        if path.is_file():
            metadata = path.stat()
            signature.update(f"{path.name}:{metadata.st_size}:{metadata.st_mtime_ns}".encode())
    files = [*ROOT.glob("*.py"), *ROOT.glob("*.json"), *(ROOT / "static").rglob("*")]
    for path in sorted(p for p in files if p.is_file() and not p.name.startswith("evaluate_")):
        signature.update(path.relative_to(ROOT).as_posix().encode("utf-8") + b"\0")
        with path.open("rb") as stream:
            signature.update(hashlib.file_digest(stream, "sha256").digest())
    return signature.hexdigest()


def running_copy(port, expected_id):
    opener = build_opener(ProxyHandler({}), _NoRedirect())
    try:
        with opener.open(f"http://127.0.0.1:{port}/api/health", timeout=1) as response:
            packet = json.load(response)
        return packet.get("service") == "skynet-mascot" and packet.get("launch_id") == expected_id
    except (URLError, OSError, ValueError, AttributeError):
        return False


def stop_process(process):
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=6)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


def try_local(stack, port=ENGINE_PORT):
    base = f"http://127.0.0.1:{port}"
    if available(base):
        return True
    if not (LLAMA.is_file() and MODEL.is_file()):
        return False
    engines = [LLAMA]
    if os.name == "nt" and COMPAT_LLAMA.is_file():
        # PF_AVX2_INSTRUCTIONS_AVAILABLE. Some older Windows versions cannot
        # report this feature, so default to the portable baseline there.
        engines = [LLAMA, COMPAT_LLAMA] if ctypes.windll.kernel32.IsProcessorFeaturePresent(40) else [COMPAT_LLAMA]
    log = stack.enter_context((MODELS / "server.log").open("wb"))
    for engine in engines:
        try:
            process = subprocess.Popen([str(engine), "-m", str(MODEL), "--host", "127.0.0.1",
                                        "--port", str(port), "-c", "2048", "-t", "3", "--parallel", "1",
                                        "--alias", "skynet-local", "--no-webui"],
                                       cwd=engine.parent, stdout=log, stderr=log,
                                       creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        except OSError:
            continue
        stack.callback(stop_process, process)
        for _ in range(120):
            if process.poll() is not None:
                break
            if available(base):
                if COMPAT_LLAMA.is_file():
                    os.environ.setdefault("SKYNET_LLM_TIMEOUT", "90" if engine == COMPAT_LLAMA else "25")
                return True
            time.sleep(.25)
        stop_process(process)
    return False


def try_pilot(stack, base, executable):
    # Accept a separately managed same-machine engine, including vLLM under Linux.
    # An external model service must never receive the customer's raw message.
    endpoint = urlsplit(model_list_url(base))
    if available(base, PILOT_MODEL_ID):
        return True
    if not (executable and PILOT_FILE.is_file()):
        return False
    log = stack.enter_context((PILOT_FILE.parent / "server.log").open("ab"))
    token = os.environ.get("SKYNET_LOCAL_TOKEN") or secrets.token_urlsafe(32)
    os.environ["SKYNET_LOCAL_TOKEN"] = token
    process = subprocess.Popen([
        executable, "--model", str(PILOT_FILE), "--alias", PILOT_MODEL_ID, "--host", endpoint.hostname,
        "--port", str(endpoint.port or 80), "--ctx-size", "8192", "--parallel", "1",
        "--gpu-layers", "99", "--no-webui"
    ], stdout=log, stderr=log, env={**os.environ, "LLAMA_API_KEY":token},
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    stack.callback(stop_process, process)
    for _ in range(240):
        if process.poll() is not None:
            return False
        if available(base, PILOT_MODEL_ID):
            return True
        time.sleep(.5)
    return False


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--profile", choices=("laptop", "skynet"), default="laptop",
                        help="laptop: local 1.5B CPU demo; skynet: closed Qwen3.8-27B commercial pilot")
    parser.add_argument("--prepare", action="store_true", help="download verified model and OCR; laptop ~1 GB, skynet ~19.4 GB")
    parser.add_argument("--model-url", default="http://127.0.0.1:8000/v1", help="loopback model-service port for the skynet profile")
    parser.add_argument("--llama-server", help="optional local GPU-enabled llama-server executable for the skynet profile")
    parser.add_argument("--rules", action="store_true", help="force the rules-only language mode")
    parser.add_argument("--port", type=int, default=8796)
    parser.add_argument("--engine-port", type=int, default=ENGINE_PORT,
                        help="localhost port of the laptop profile's local llama.cpp engine")
    parser.add_argument("--open", action="store_true", help="open the demo site in your browser")
    parser.add_argument("--db", type=Path, default=ROOT / ".runtime/signal-demo.sqlite3")
    args = parser.parse_args()
    if not 0 <= args.port <= 65535 or not 1 <= args.engine_port <= 65535:
        parser.error("--port must be 0–65535, and --engine-port must be 1–65535.")
    if args.profile == "laptop" and not args.rules and args.port == args.engine_port:
        parser.error("The website and model need different loopback ports.")
    if args.profile == "skynet" and args.engine_port != ENGINE_PORT:
        parser.error("Use --model-url for the skynet profile. --engine-port selects the laptop engine.")
    if args.profile == "skynet" and args.rules:
        parser.error("the skynet profile requires a running Qwen3.8-27B")
    if args.profile == "skynet":
        try:
            model_list_url(args.model_url)
        except ValueError as exc:
            parser.error(str(exc))
    if args.prepare:
        prepare_ocr()
        if args.profile == "skynet":
            PILOT_FILE.parent.mkdir(parents=True, exist_ok=True)
            print("Preparing pinned Qwen3.8-27B Q4_K_M (19.4 GB)…", flush=True)
            verified_download(PILOT_URL, PILOT_FILE, PILOT_HASH)
        else:
            install_local()
    fingerprint = launch_id(args)
    if args.open and args.port and not args.prepare and running_copy(args.port, fingerprint):
        webbrowser.open(f"http://127.0.0.1:{args.port}/site")
        return
    with ExitStack() as stack:
        if args.profile == "skynet":
            live = try_pilot(stack, args.model_url, args.llama_server or shutil.which("llama-server"))
            if not live:
                raise SystemExit("Start a loopback engine serving Qwen/Qwen3.8-27B at --model-url, or run --profile skynet --prepare with a GPU-enabled llama-server on PATH.")
            os.environ.update(SKYNET_LOCAL_URL=args.model_url, SKYNET_LOCAL_MODEL=PILOT_MODEL_ID)
        else:
            live = not args.rules and try_local(stack, args.engine_port)
            if live:
                os.environ.update(SKYNET_LOCAL_URL=f"http://127.0.0.1:{args.engine_port}/v1", SKYNET_LOCAL_MODEL="skynet-local")
        os.environ["SKYNET_LANGUAGE"] = "local" if live else "rules"
        try:
            app = make_server(args.port, args.db)
        except OSError as error:
            if not args.open or (error.errno != errno.EADDRINUSE and getattr(error, "winerror", None) != 10048):
                raise
            app = make_server(0, args.db)
        stack.enter_context(app)
        app.launch_id = fingerprint
        page = f"http://127.0.0.1:{app.server_port}/site"
        print(f"{page}  |  language={os.environ['SKYNET_LANGUAGE']}", flush=True)
        if args.open:
            webbrowser.open(page)
        try:
            app.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
