"""One-use registration questions shared with the native server.

Use the primary database and a dedicated BEGIN IMMEDIATE transaction per call.
Commit a False result before reporting the validation error to the client.
"""

from __future__ import annotations

import base64
import hmac
import secrets
import struct
import zlib

from .core import Problem, digest, need, now, uid

SCHEMA = """
CREATE TABLE IF NOT EXISTS site_questions (
    id TEXT PRIMARY KEY, peer TEXT NOT NULL, proof TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS site_question_expiry ON site_questions(expires);
CREATE TABLE IF NOT EXISTS site_attempts (
    peer TEXT NOT NULL, step TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS site_attempt_window ON site_attempts(peer,step,expires);
CREATE INDEX IF NOT EXISTS site_attempt_expiry ON site_attempts(expires);
"""

# Five-bit rows in display order, for 0..9, +, = and ?. No font or image service.
_GLYPHS = (
    (14, 17, 19, 21, 25, 17, 14),
    (4, 12, 4, 4, 4, 4, 14),
    (14, 17, 1, 2, 4, 8, 31),
    (30, 1, 1, 14, 1, 1, 30),
    (2, 6, 10, 18, 31, 2, 2),
    (31, 16, 16, 30, 1, 1, 30),
    (14, 16, 16, 30, 17, 17, 14),
    (31, 1, 2, 4, 8, 8, 8),
    (14, 17, 17, 14, 17, 17, 14),
    (14, 17, 17, 15, 1, 1, 14),
    (0, 4, 4, 31, 4, 4, 0),
    (0, 0, 31, 0, 31, 0, 0),
    (14, 17, 1, 2, 4, 0, 4),
)


def _image(left: int, right: int) -> str:
    """Render the same expression as the screen-reader text, without metadata."""
    width, height = 160, 48
    pixels = bytearray((b"\x00" + b"\xfa" * width) * height)
    for i, glyph in enumerate((left // 10, left % 10, 10, right, 11, 12)):
        for y, row in enumerate(_GLYPHS[glyph]):
            for x in range(5):
                if row & (16 >> x):
                    for dy in range(4):
                        start = (10 + y * 4 + dy) * (width + 1) + 1 + 10 + i * 24 + x * 4
                        pixels[start : start + 4] = b"\x20" * 4

    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    png = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 0, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(pixels))
        + chunk(b"IEND", b"")
    )
    return "data:image/png;base64," + base64.b64encode(png).decode("ascii")


def _attempt(db, peer: str, step: str, limit: int, stamp: int) -> str:
    """Only the transport supplies peer. Both servers use the same rolling minute."""
    need(
        db.in_transaction and isinstance(peer, str) and 0 < len(peer) <= 128 and peer.isascii(),
        "服务暂时不可用",
        503,
    )
    key = digest("site-registration/" + peer)
    count, expiry = db.execute(
        "SELECT COUNT(*), MIN(expires) FROM site_attempts WHERE peer=? AND step=? AND expires>?",
        (key, step, stamp),
    ).fetchone()
    if count >= limit:
        raise Problem("操作过于频繁，请稍后再试", 429, retryAfter=(expiry - stamp + 999) // 1000)
    db.execute("DELETE FROM site_attempts WHERE expires<=?", (stamp,))
    db.execute("DELETE FROM site_questions WHERE expires<=?", (stamp,))
    db.execute("INSERT INTO site_attempts(peer,step,expires) VALUES(?,?,?)", (key, step, stamp + 60_000))
    return key


def challenge(db, peer: str) -> dict:
    stamp = now()
    key = _attempt(db, peer, "challenge", 30, stamp)
    left, right = secrets.randbelow(80) + 10, secrets.randbelow(9) + 1
    qid, expires = uid(), stamp + 180_000
    db.execute(
        "INSERT INTO site_questions(id,peer,proof,expires) VALUES(?,?,?,?)",
        (qid, key, digest(f"{qid}:{left + right}"), expires),
    )
    return {
        "challengeId": qid,
        "image": _image(left, right),
        "alternative": f"请计算 {left} + {right} 的结果",
        "expiresAt": expires,
    }


def consume(db, peer: str, challenge_id: str, answer: str) -> bool:
    """A wrong answer uses up the matching question. Other peers cannot cancel it."""
    stamp = now()
    key = _attempt(db, peer, "register", 12, stamp)
    if not isinstance(challenge_id, str) or len(challenge_id) != 24 or not challenge_id.isascii():
        return False
    row = db.execute(
        "SELECT proof FROM site_questions WHERE id=? AND peer=? AND expires>?", (challenge_id, key, stamp)
    ).fetchone()
    if not row:
        return False
    db.execute("DELETE FROM site_questions WHERE id=?", (challenge_id,))
    if not isinstance(answer, str) or len(answer) > 16 or not answer.isascii():
        return False
    answer = answer.strip(" \t\r\n")
    return (
        len(answer) == 2
        and answer.isdigit()
        and hmac.compare_digest(row[0], digest(f"{challenge_id}:{answer}"))
    )
