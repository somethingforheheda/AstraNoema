"""Registration questions use only the primary SQLite database and local image data."""

import base64
import re
import struct
import threading
import zlib
from concurrent.futures import ThreadPoolExecutor

import pytest

from team import site_verification as verification
from team.core import Problem, Site

PEER = "192.0.2.1"
OTHER = "2001:db8::2"


@pytest.fixture
def site(tmp_path):
    primary = Site(tmp_path / "site", origin="http://testserver", lab=True)
    with primary.db(write=True) as db:
        db.executescript(verification.SCHEMA)
    return primary


def ask(site, peer=PEER):
    with site.db(write=True) as db:
        return verification.challenge(db, peer)


def answer(question):
    left, right = map(int, re.findall(r"[0-9]+", question["alternative"]))
    return str(left + right)


def submit(site, question, value, peer=PEER):
    with site.db(write=True) as db:
        return verification.consume(db, peer, question["challengeId"], value)


def test_accessible_question_and_local_png(site, monkeypatch):
    monkeypatch.setattr(verification, "now", lambda: 1_900_000_000_000)
    question = ask(site)
    assert set(question) == {"challengeId", "image", "alternative", "expiresAt"}
    assert question["expiresAt"] == 1_900_000_180_000
    prefix, payload = question["image"].split(",", 1)
    assert prefix == "data:image/png;base64"
    png = base64.b64decode(payload, validate=True)
    assert png.startswith(b"\x89PNG\r\n\x1a\n")
    assert struct.unpack(">IIBBBBB", png[16:29]) == (160, 48, 8, 0, 0, 0, 0)
    chunks = {}
    pos = 8
    while pos < len(png):
        size, kind = struct.unpack(">I4s", png[pos : pos + 8])
        end = pos + 8 + size
        assert zlib.crc32(png[pos + 4 : end]) == int.from_bytes(png[end : end + 4], "big")
        chunks[kind] = png[pos + 8 : end]
        pos = end + 4
    assert list(chunks) == [b"IHDR", b"IDAT", b"IEND"]
    pixels = zlib.decompress(chunks[b"IDAT"])
    assert len(pixels) == 161 * 48
    # All six glyphs are visible and high contrast. The text version is independently usable.
    for i in range(6):
        cell = [pixels[161 * y + 11 + i * 24 + x] for y in range(10, 38) for x in range(20)]
        assert max(cell) - min(cell) > 180
    assert submit(site, question, " " + answer(question) + " ")
    assert not submit(site, question, answer(question))


@pytest.mark.parametrize("value", ["00", "", None, 23, [], {}, "１２", "0" * 100, "\ud800"])
def test_invalid_answer_consumes_question(site, value):
    question = ask(site)
    assert not submit(site, question, value)
    assert not submit(site, question, answer(question))


def test_expiry_peer_binding_and_cleanup(site, monkeypatch):
    stamp = 1_900_000_000_000
    monkeypatch.setattr(verification, "now", lambda: stamp)
    first = ask(site)
    second = ask(site)
    assert not submit(site, first, answer(first), OTHER)
    stamp = first["expiresAt"] - 1
    assert submit(site, first, answer(first))
    stamp += 1
    assert not submit(site, second, answer(second))
    with site.db() as db:
        assert db.execute("SELECT COUNT(*) FROM site_questions").fetchone()[0] == 0
        assert db.execute("SELECT COUNT(*) FROM site_attempts").fetchone()[0] == 2
        assert db.execute("SELECT COUNT(*) FROM site_attempts WHERE peer IN (?,?)", (PEER, OTHER)).fetchone()[0] == 0


def test_rolling_rate_limits_survive_reopen_and_expire(site, monkeypatch):
    stamp = 1_900_000_000_000
    monkeypatch.setattr(verification, "now", lambda: stamp)
    first = ask(site)
    stamp += 500
    for _ in range(29):
        ask(site)
    reopened = Site(site.root, origin=site.origin, lab=True, create=False)
    with pytest.raises(Problem) as limited:
        ask(reopened)
    assert limited.value.status == 429 and limited.value.details["retryAfter"] == 60
    for _ in range(12):
        assert not submit(reopened, {"challengeId": None}, "")
    with pytest.raises(Problem) as limited:
        submit(site, first, answer(first))
    assert limited.value.status == 429
    independent = ask(site, OTHER)
    assert submit(site, independent, answer(independent), OTHER)
    stamp += 59_500
    ask(site)
    with pytest.raises(Problem) as limited:
        ask(site)
    assert limited.value.details["retryAfter"] == 1
    with pytest.raises(Problem) as limited:
        submit(site, first, answer(first))
    assert limited.value.details["retryAfter"] == 1
    stamp += 500
    assert submit(site, first, answer(first))


def test_concurrent_submissions_admit_one_and_record_every_attempt(site):
    question = ask(site)
    barrier = threading.Barrier(8)

    def send(_):
        barrier.wait(timeout=5)
        return submit(site, question, answer(question))

    with ThreadPoolExecutor(max_workers=8) as pool:
        assert sum(pool.map(send, range(8))) == 1
    with site.db() as db:
        assert db.execute("SELECT COUNT(*) FROM site_attempts WHERE step='register'").fetchone()[0] == 8
        assert db.execute("SELECT COUNT(*) FROM site_questions").fetchone()[0] == 0


def test_requires_a_database_transaction_and_transport_peer(site):
    for peer in (None, "", "x" * 129, "\ud800"):
        with pytest.raises(Problem) as missing:
            ask(site, peer)
        assert missing.value.status == 503
    with site.db(write=True) as db:
        assert db.execute("SELECT COUNT(*) FROM site_attempts").fetchone()[0] == 0
        db.commit()
        with pytest.raises(Problem) as missing:
            verification.challenge(db, PEER)
        assert missing.value.status == 503
