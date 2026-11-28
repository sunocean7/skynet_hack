"""Prepare same-origin, hash-pinned RuBERT and ONNX Runtime assets for the public demo."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import tempfile
from urllib.request import urlopen

HERE = Path(__file__).resolve().parent
MODEL = "https://huggingface.co/TrendHD/rubert-tiny2-int8/resolve/0580fbdeab7db787152458828ac57ac7f157ab90/onnx/rubert-tiny2-int8.onnx"
TOKENIZER = "https://huggingface.co/cointegrated/rubert-tiny2/resolve/e8ed3b0c8bbf4fb6984c3de043bf7d2f4e5969ae/tokenizer.json"
JS = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/"
ORT_SOURCE = "https://cdn.jsdelivr.net/gh/microsoft/onnxruntime@v1.22.0/"
FILES = {
    "encoder.onnx": (MODEL, "c846bfd6d3d01599967a59a4fd36a4350ad4092f3c02232158ca67913ee71d9e"),
    "tokenizer.json": (TOKENIZER, "45cc9f974145661db6bc020795839d1dc371adc19a9c78b910393209b4fe5efc"),
    "ort.wasm.min.js": (JS+"ort.wasm.min.js", "65e09376df69107e881b5c34d2d37aed333a366b6d941073ec518168e269b87d"),
    "ort-wasm-simd-threaded.mjs": (JS+"ort-wasm-simd-threaded.mjs", "30dd851d9c00622940500f71ddd2ff8820c5cb65270816080175b958705385a8"),
    "ort-wasm-simd-threaded.wasm": (JS+"ort-wasm-simd-threaded.wasm", "71aef04959c5c1b6de461b6538e2058e306610034a85aad2742d0c7fd4533fe4"),
    "LICENSE": (ORT_SOURCE+"LICENSE", "2f07c72751aed99790b8a4869cf2311df85a860b22ded05fa22803587a48922c"),
    "ThirdPartyNotices.txt": (ORT_SOURCE+"ThirdPartyNotices.txt", "e9e90971a8e75a9a8ac0c6412e29c1202d079998389915aa485f46c816c3b4cc"),
}


def verified_asset(cache, name):
    url, expected = FILES[name]
    path = cache / name
    if path.is_file() and hashlib.sha256(path.read_bytes()).hexdigest() == expected:
        return path
    with urlopen(url, timeout=90) as response:
        content = response.read()
    if hashlib.sha256(content).hexdigest() != expected:
        raise ValueError(f"Unexpected digest for {name}")
    with tempfile.NamedTemporaryFile(dir=cache, delete=False) as tmp:
        tmp.write(content)
        temp_path = tmp.name
    os.replace(temp_path, path)
    return path


def stage_semantic(dest: Path, cache: Path) -> list[Path]:
    dest.mkdir(parents=True, exist_ok=True)
    cache.mkdir(parents=True, exist_ok=True)
    names = ["encoder-worker.js", "head.json", "LICENSE-rubert.txt"]
    for name in names:
        shutil.copyfile(HERE / name, dest / name)
    assets = {name: verified_asset(cache, name) for name in FILES}
    for name in ["ort.wasm.min.js", "ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"]:
        shutil.copyfile(assets[name], dest / name)
        names.append(name)
    # No deployed file exceeds 25 MiB. ONNX Runtime receives the exact reassembled weight bytes.
    weights = assets["encoder.onnx"].read_bytes()
    cut = 16 * 1024 * 1024
    for index, chunk in enumerate((weights[:cut], weights[cut:])):
        name = f"model-{index}.bin"
        (dest / name).write_bytes(chunk)
        names.append(name)
    vocabulary = json.loads(assets["tokenizer.json"].read_text(encoding="utf-8"))["model"]["vocab"]
    (dest / "vocab.json").write_text(json.dumps(vocabulary, ensure_ascii=False, separators=(",",":")), encoding="utf-8")
    (dest / "LICENSE-onnxruntime.txt").write_bytes(assets["LICENSE"].read_bytes()+b"\n\n"+assets["ThirdPartyNotices.txt"].read_bytes())
    return [dest / name for name in [*names, "vocab.json", "LICENSE-onnxruntime.txt"]]
