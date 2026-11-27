"""Install pinned browser OCR assets from upstream. No photos are involved."""

import base64
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import tarfile
import tempfile
from urllib.request import urlopen


DEST = Path(__file__).resolve().parent / ".runtime" / "ocr"
JS = "https://registry.npmjs.org/tesseract.js/-/tesseract.js-6.0.1.tgz"
JS_HASH = "/sPvMvrCtgxnNRCjbTYbr7BRu0yfWDsMZQ2a/T5aN/L1t8wUQN6tTWv6p6FwzpoEBA0jrN2UD2SX4QQFRdoDbA=="
CORE = "https://registry.npmjs.org/tesseract.js-core/-/tesseract.js-core-6.1.2.tgz"
CORE_HASH = "pv4GjmramjdObhDyR1q85Td8X60Puu/lGQn7Kw2id05LLgHhAcWgnz6xSdMCSxBMWjQDmMyDXPTC2aqADdpiow=="
EN = "https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/4.1.0/eng.traineddata"
EN_HASH = "7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2"


def fetch(url, algorithm, digest):
    with urlopen(url, timeout=90) as response:
        data = response.read()
    if hashlib.new(algorithm, data).digest() != digest:
        raise ValueError(f"Checksum mismatch: {url}")
    return data


def install_bundle(stage, url, digest, files):
    data = fetch(url, "sha512", base64.b64decode(digest))
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as bundle:
        for source, name in files.items():
            with bundle.extractfile("package/" + source) as stream:
                (stage / name).write_bytes(stream.read())


def prepare():
    DEST.parent.mkdir(parents=True, exist_ok=True)
    manifest = DEST / "manifest.json"
    if manifest.is_file():
        files = json.loads(manifest.read_text())
        if files and all((DEST / k).is_file() and (DEST / k).stat().st_size == v for k, v in files.items()):
            print("OCR assets ready.")
            return
    with tempfile.TemporaryDirectory(dir=DEST.parent) as temp:
        stage = Path(temp)
        install_bundle(stage, JS, JS_HASH, {"dist/tesseract.min.js": "tesseract.min.js",
                                            "dist/worker.min.js": "worker.min.js", "LICENSE.md": "TesseractJS-LICENSE.txt"})
        # The WASM binary is embedded in the .wasm.js distribution used by browser workers.
        core = {f"tesseract-core{variant}-lstm.wasm.js": f"tesseract-core{variant}-lstm.wasm.js" for variant in ("", "-simd")}
        core["LICENSE"] = "TesseractCore-LICENSE.txt"
        install_bundle(stage, CORE, CORE_HASH, core)
        (stage / "eng.traineddata.gz").write_bytes(gzip.compress(fetch(EN, "sha256", bytes.fromhex(EN_HASH)), mtime=0))
        sizes = {f.name: f.stat().st_size for f in stage.iterdir()}
        DEST.mkdir(exist_ok=True)
        for f in stage.iterdir():
            os.replace(f, DEST / f.name)
        (stage / "manifest.json").write_text(json.dumps(sizes))
        os.replace(stage / "manifest.json", manifest)
    print("OCR assets ready.")


if __name__ == "__main__":
    prepare()
