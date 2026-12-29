"""Make the small, offline Chinese lookup table used in Team AI retrieval.

Input files are tokenizer.json and model.safetensors from the fixed revision
below. This script accepts local files only and does not import model code.
"""

import argparse
import hashlib
import json
import re
import struct
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE = "https://huggingface.co/minishlab/potion-multilingual-128M/tree/73908c3438cf03b6a01bcb9611d62b23d0726f08"
TOKENIZER = "19f1909063da3cfe3bd83a782381f040dccea475f4816de11116444a73e1b6a1"
WEIGHTS = "14b5eb39cb4ce5666da8ad1f3dc6be4346e9b2d601c073302fa0a31bf7943397"


def check(path, expected):
    with path.open("rb") as f:
        if hashlib.file_digest(f, "sha256").hexdigest() != expected:
            raise ValueError(f"Unexpected input: {path.name}")


def build(folder):
    json_path, weights_path = folder / "tokenizer.json", folder / "model.safetensors"
    check(json_path, TOKENIZER)
    check(weights_path, WEIGHTS)
    model = json.loads(json_path.read_text(encoding="utf-8"))["model"]
    if model["type"] != "Unigram":
        raise ValueError("Expected a Unigram vocabulary")
    selected = {}
    for row, (word, log_prob) in enumerate(model["vocab"]):
        if not re.fullmatch(r"▁?[\u3400-\u9fff]{1,6}", word):
            continue
        key = word.lstrip("▁")
        if word == key or key not in selected:
            selected[key] = (row, log_prob)

    # Include upstream credit and the MIT grant inside the distributable data.
    grant = (ROOT / "LICENSE").read_text(encoding="utf-8").split("Permission is hereby granted", 1)[1]
    notice = (
        "Boundless CJK vectors v1\n"
        "Quantized subset of MinishLab potion-multilingual-128M\n" + SOURCE + "\n"
        "Stephan Tulkens and Thomas van Dongen, Model2Vec\n"
        "BGE-M3 tokenizer subset, Beijing Academy of Artificial Intelligence\n"
        "MIT License\nCopyright (c) 2024 Thomas van Dongen\n"
        "Copyright (c) the respective model authors and contributors\n\nPermission is hereby granted" + grant
    )
    table = bytearray(notice.encode("utf-8") + b"\0")
    with weights_path.open("rb") as f:
        size, = struct.unpack("<Q", f.read(8))
        meta = json.loads(f.read(size))["embeddings"]
        count = len(model["vocab"])
        if meta != {"dtype": "F32", "shape": [count, 256], "data_offsets": [0, count * 1024]}:
            raise ValueError("Unexpected embedding size or data type")
        for word, (row, cost) in selected.items():
            f.seek(8 + size + row * 1024)
            weights = struct.unpack("<256f", f.read(1024))
            raw = word.encode("utf-8")
            table.extend(struct.pack("<Bf", len(raw), cost))
            table.extend(raw)
            # One common scale preserves the token norms learned by the model.
            table.extend(max(1, min(255, 128 + round(v * 34))) for v in weights)
    return table


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("folder", type=Path)
    cli.add_argument("--output", type=Path, default=ROOT / "team/zh_vectors.bin")
    args = cli.parse_args()
    data = build(args.folder)
    args.output.write_bytes(data)
    print(hashlib.sha256(data).hexdigest(), args.output.name, len(data))
