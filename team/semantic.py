"""Local static Chinese sentence embeddings for already authorized fragments.

Only the read-only model is cached. Queries, text, derived vectors and rankings
are request-local. The model format and inputs are defined in ops/zh-vectors.py.
"""

import hashlib
import math
import re
import struct
from functools import cached_property, lru_cache
from itertools import repeat
from operator import mul, sub
from pathlib import Path

MODEL = Path(__file__).with_name("zh_vectors.bin")
CHECKSUM = "4c48ae1f2ecd95aa9a72bc3c89f1c3d8938b02fd7057789ce88b05457d8b19ee"
CJK = re.compile(r"[\u3400-\u9fff]+")
_VECTOR = struct.Struct("<256H")
_ENTRY = struct.Struct("<Bf")


class _Vocabulary(dict):
    @cached_property
    def widths(self):
        # A piece longer than two characters must have a known suffix.
        # Try longest first to preserve the original Viterbi tie break.
        widths = {}
        for word in self:
            if 2 < len(word) <= 6:
                widths.setdefault(word[-2:], {2, 1}).add(len(word))
        return {suffix: tuple(sorted(sizes, reverse=True)) for suffix, sizes in widths.items()}


@lru_cache(maxsize=1)
def vocabulary():
    try:
        data = MODEL.read_bytes()
    except OSError:
        return {}
    if hashlib.sha256(data).hexdigest() != CHECKSUM:
        return {}
    words = _Vocabulary()
    cursor = data.index(b"\0") + 1
    lanes = bytearray(_VECTOR.size)
    while cursor < len(data):
        length, weight = _ENTRY.unpack_from(data, cursor)
        cursor += _ENTRY.size
        word = data[cursor:cursor + length].decode("utf-8")
        cursor += length
        # Store 8-bit unsigned coordinates in 16-bit lanes. Adding up to
        # 240 token vectors cannot carry into a neighbouring coordinate.
        lanes[::2] = data[cursor:cursor + 256]
        words[word] = (weight, int.from_bytes(lanes, "little"))
        cursor += 256
    return words


def _tokens(text, words):
    # Viterbi over the retained Unigram pieces. Unknown characters break a
    # token instead of dropping the rest of a word or borrowing a nearby ID.
    widths = words.widths
    for run in CJK.findall(text):
        values = [0.0]
        steps = []
        for end in range(1, len(run) + 1):
            best = values[-1] - 30.0
            start, vector = end - 1, 0
            sizes = widths.get(run[end - 2:end], (2, 1)) if end > 1 else (1,)
            for size in sizes:
                pos = end - size
                if pos < 0:
                    continue
                piece = words.get(run[pos:end])
                if piece and (score := values[pos] + piece[0]) > best:
                    best, start, vector = score, pos, piece[1]
            values.append(best)
            steps.append((start, vector))
        pos = len(run)
        while pos:
            pos, vector = steps[pos - 1]
            if vector:
                yield vector


def _dot(a, b):
    if hasattr(math, "sumprod"):
        return math.sumprod(a, b)
    return sum(map(mul, a, b))


def encode(text, *, characters=False):
    if not CJK.search(text) or not (words := vocabulary()):
        return None
    count = packed = 0
    # A character-only pass avoids full token segmentation work on
    # a long selection's tail. Both encodings use the same frozen weights.
    fragment = text[:240]
    stream = ((piece[1] for ch in fragment if (piece := words.get(ch))) if characters
              else _tokens(fragment, words))
    for token in stream:
        packed += token
        count += 1
    if not count:
        return None
    bias = 128 * count
    lanes = _VECTOR.unpack(packed.to_bytes(_VECTOR.size, "little"))
    coords = tuple(map(sub, lanes, repeat(bias)))
    length = math.sqrt(_dot(coords, coords))
    return (coords, length) if length else None


def similarity(query, text, *, characters=False):
    vector = encode(text, characters=characters)
    if not vector:
        return 0.0
    return _dot(query[0], vector[0]) / (query[1] * vector[1])
