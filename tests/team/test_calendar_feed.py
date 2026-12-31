"""Synthetic iCalendar reads only. The transport never contacts an external host."""
import asyncio
import contextlib

import httpx
import pytest
from conftest import ORIGIN, connect, post

from team import calendar_feed
from team.core import Problem


def test_subscription_address_and_limits(monkeypatch):
    url = "https://calendar.example/team.ics?sample=one"
    assert calendar_feed.subscription_url(url.replace("https", "webcal")) == url
    for invalid in ("http://example.org/events", "file:///calendar.ics", "https://user@example.org/test"):
        with pytest.raises(Problem):
            calendar_feed.subscription_url(invalid)

    class Source:
        status = 200
        chunks = [b"BEGIN:VCALENDAR\r\n", b"VERSION:2.0\r\nEND:VCALENDAR\r\n"]

        @contextlib.asynccontextmanager
        async def stream(self, method, address, headers):
            assert (method, address) == ("GET", url)
            assert headers == {"Accept": "text/calendar", "Accept-Encoding": "identity"}
            yield self

        async def aiter_stream(self):
            for part in self.chunks:
                yield part

    feed = Source()

    @contextlib.asynccontextmanager
    async def pool(**kwargs):
        assert isinstance(kwargs["network_backend"], calendar_feed.PublicNetwork)
        yield feed

    monkeypatch.setattr(calendar_feed.httpcore, "AsyncConnectionPool", pool)
    assert asyncio.run(calendar_feed.fetch_calendar(url)) == b"".join(feed.chunks).decode()
    for feed.status, feed.chunks in (
        (302, feed.chunks), (200, [b"<html>no calendar</html>"]),
        (200, [b"BEGIN:VCALENDAR\r\n", b"x" * calendar_feed.MAX_FEED]), (200, [b"\xff"]),
    ):
        with pytest.raises(Problem):
            asyncio.run(calendar_feed.fetch_calendar(url))


def test_calendar_route_checks_source_before_reading(server):
    app, client, _ = server
    child = post(client, "workspace-create", name="Calendar")
    with connect(app) as visitor:
        for prefix in ("", "/w/" + child["id"]):
            path = prefix + "/api/calendar"
            invalid = {"url": "not a calendar address"}
            assert visitor.post(path, json=invalid).status_code == 401
            assert client.post(path, json={"url": "x" * 16384}).status_code == 413
            reply = client.post(path, json=invalid)
            assert reply.status_code == 422
            assert "webcal" in reply.json()["error"]


@pytest.mark.asyncio
async def test_calendar_worker_returns_only_the_requested_feed(server, monkeypatch, tmp_path):
    from team.worker import worker_app

    _, client, site = server
    child = post(client, "workspace-create", name="Calendar")
    app = worker_app(site, tmp_path / "unused.sock")
    sample = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n"
    reads = []

    async def read(url):
        reads.append(url)
        return sample

    monkeypatch.setattr(calendar_feed, "fetch_calendar", read)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app), base_url=client.base_url, cookies=client.cookies,
        headers={"Host": "testserver", "Origin": ORIGIN, "X-Boundless": "1"},
    ) as worker:
        for prefix in ("", "/w/" + child["id"]):
            reply = await worker.post(prefix + "/api/calendar", json={"url": "webcal://calendar.example/one.ics"})
            assert reply.status_code == 200, reply.text
            assert reply.json() == {"text": sample}
            assert reply.headers["cache-control"] == "no-store"
    assert reads == ["https://calendar.example/one.ics"] * 2
