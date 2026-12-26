"""Test scheduling with a synthetic clock, the real SQLite transactions and no model calls."""

import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from zoneinfo import ZoneInfo

from team import automation, shared_agents
from team.core import SCHEMA, Actor, Problem, Site, load


def instant(local, zone="America/New_York", fold=0):
    return int(
        datetime.fromisoformat(local)
        .replace(tzinfo=ZoneInfo(zone), fold=fold)
        .timestamp()
        * 1000
    )


class ScheduleContract(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.site = Site.__new__(Site)
        self.site.path = Path(folder.name) / "fixture.sqlite3"
        self.site.next_diagnostics_cleanup = 10**15
        self.clock = instant("2026-01-01T00:00")
        for stub in (
            patch.object(automation, "now", lambda: self.clock),
            patch.object(automation, "gateway", return_value=None),
        ):
            stub.start()
            self.addCleanup(stub.stop)
        with self.site.db(True) as db:
            db.executescript(SCHEMA)
            shared_agents.init(db)
            for uid in ("owner", "member"):
                db.execute(
                    "INSERT INTO users(id,username,name,kind) VALUES(?,?,?,'member')",
                    (uid, uid, uid),
                )
                db.execute(
                    "INSERT INTO providers(id,user,updated) VALUES(?,?,1)", (uid, uid)
                )

    def manage(self, action, owner="owner", **data):
        with self.site.db(True) as db:
            scope = SimpleNamespace(
                db=db,
                u=Actor(owner, owner, "member"),
                role=lambda _: 5,
                ai_ok=lambda _: True,
                access=1,
            )
            return automation.manage(self.site, scope, action, data)

    def save(self, owner="owner", **changes):
        options = {
            "name": "例行",
            "instruction": "合成内容",
            "trigger": "schedule",
            "routine": True,
            "pages": ["page"],
            "interval": 1440,
            "timeZone": "America/New_York",
            "enabled": True,
            "provider": owner,
            "model": "fixture",
            "next": self.clock,
        }
        return self.manage("agent-save", owner, **{**options, **changes})["id"]

    def state(self, key):
        with self.site.db() as db:
            return load(
                db.execute("SELECT settings FROM agents WHERE id=?", (key,)).fetchone()[
                    0
                ]
            )

    def editor(self, key):
        cfg = self.state(key)
        return {
            "id": key,
            "expectedNext": cfg["next"],
            "expectedVersion": cfg["version"],
            "expectedEnabled": cfg["enabled"],
        }

    def tick(self, when):
        self.clock = when
        work = automation.pickup(self.site)
        if work:
            with self.site.db(True) as db:
                db.execute(
                    "UPDATE jobs SET status='done', done=? WHERE id=?",
                    (when, work["id"]),
                )
        return work

    def test_spring_clock_and_edit_from_another_zone(self):
        for minutes, start, end in (
            (1440, "2026-03-07T02:30:25", "2026-03-09T02:30:25"),
            (10080, "2026-03-01T02:30:25", "2026-03-15T02:30:25"),
        ):
            with self.subTest(interval=minutes):
                key = self.save(interval=minutes, next=instant(start))
                self.assertIsNotNone(self.tick(instant(start)))
                gap = instant("2026-03-08T15:30:25", "Asia/Shanghai")
                self.assertEqual(gap, instant("2026-03-08T03:30:25"))
                self.assertEqual(self.state(key)["next"], gap)
                self.save(
                    **self.editor(key), next=gap, interval=minutes, name="仅改名称"
                )
                self.assertIsNotNone(self.tick(gap))
                self.assertEqual(self.state(key)["next"], instant(end))
                self.save(id=key, next=instant(end), interval=minutes, enabled=False)

    def test_fall_daily_once_hourly_twice_and_explicit_second_fold(self):
        first = instant("2026-11-01T01:30")
        second = instant("2026-11-01T01:30", fold=1)
        self.assertEqual(second - first, 3600000)
        daily = self.save(next=first)
        later = self.save(next=second)
        self.save(
            **self.editor(later), next=instant("2026-11-01T14:30", "Asia/Shanghai")
        )
        self.assertEqual(self.tick(first)["agent"], daily)
        self.assertIsNone(self.tick(first))
        self.assertEqual(self.tick(second)["agent"], later)
        self.assertIsNone(self.tick(second))
        for key in (daily, later):
            self.assertEqual(self.state(key)["next"], instant("2026-11-02T01:30"))
        hourly = {"interval": 60, "next": first, "timeZone": "America/New_York"}
        self.assertEqual(automation.next_schedule(hourly, first), second)

    def test_weekdays_and_intentional_time_change(self):
        friday = instant("2026-03-06T09:05")
        key = self.save(weekdays=True, next=friday)
        self.assertIsNotNone(self.tick(friday))
        self.assertEqual(self.state(key)["next"], instant("2026-03-09T09:05"))
        changed = instant("2026-03-09T15:45")
        self.save(**self.editor(key), next=changed)
        self.assertIsNotNone(self.tick(changed))
        self.assertEqual(self.state(key)["next"], instant("2026-03-10T15:45"))

    def test_rate_limit_defers_instead_of_losing_due_run(self):
        key = self.save()
        prior = self.clock - 3599999
        with self.site.db(True) as db:
            db.executemany(
                "INSERT INTO jobs VALUES(?,?,?,'done','',?)",
                [(str(i), key, prior, prior) for i in range(16)],
            )
        self.assertIsNone(self.tick(self.clock))
        self.assertIsNotNone(self.tick(self.clock + 2))
        self.assertIsNone(self.tick(self.clock))

    def test_queued_run_still_coalesces(self):
        key = self.save()
        self.manage("agent-run", id=key)
        self.assertEqual(self.tick(self.clock)["agent"], key)
        self.assertIsNone(self.tick(self.clock))
        self.assertGreater(self.state(key)["next"], self.clock)

    def test_concurrent_pickup(self):
        self.save()
        with ThreadPoolExecutor(max_workers=6) as pool:
            self.assertEqual(
                sum(bool(r) for r in pool.map(automation.pickup, [self.site] * 6)), 1
            )

    def test_stale_edit_must_not_replay_a_claimed_tick(self):
        due = self.clock + 30000
        key = self.save(next=due)
        old = self.editor(key)
        self.assertIsNotNone(self.tick(due))
        for data in ({"id": key, "next": due}, dict(**old, next=due + 3600000)):
            with self.assertRaises(Problem) as conflict:
                self.save(**data)
            self.assertEqual(conflict.exception.status, 409)
        self.assertIsNone(self.tick(self.clock + 1))

    def test_pause_edit_and_owner_before_version_check(self):
        key = self.save()
        stale = self.editor(key)
        self.manage("agent-pause", id=key)
        self.clock += 60000
        with self.assertRaises(Problem) as conflict:
            self.save(**stale)
        self.assertEqual(conflict.exception.status, 409)
        with self.assertRaises(Problem) as denied:
            self.save(owner="member", **stale)
        self.assertEqual(denied.exception.status, 403)
        paused = self.editor(key)
        self.save(**paused, enabled=False, next=paused["expectedNext"], name="继续暂停")
        self.assertFalse(self.state(key)["enabled"])
        self.assertEqual(self.state(key)["next"], paused["expectedNext"])
        self.assertIsNone(self.tick(self.clock))

    def test_concurrent_edits_use_original_version(self):
        key = self.save()
        original = self.editor(key)

        def edit(name):
            try:
                self.save(name=name, **original)
                return 200
            except Problem as error:
                return error.status

        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sorted(pool.map(edit, ["甲", "乙"])), [200, 409])

    def test_creation_retry(self):
        with ThreadPoolExecutor(max_workers=4) as pool:
            ids = list(pool.map(lambda _: self.save(requestId="createA"), range(4)))
        self.assertEqual(len(set(ids)), 1)
        self.assertNotEqual(ids[0], self.save(owner="member", requestId="createA"))
        self.manage("agent-pause", id=ids[0])
        self.assertEqual(self.save(requestId="createA"), ids[0])
        self.assertFalse(self.state(ids[0])["enabled"])
        with self.assertRaises(Problem) as conflict:
            self.save(requestId="createA", name="不同任务")
        self.assertEqual(conflict.exception.status, 409)
        self.manage("agent-delete", id=ids[0])
        with self.assertRaises(Problem) as deleted:
            self.save(requestId="createA")
        self.assertEqual(deleted.exception.status, 409)
        self.assertNotEqual(self.save(), self.save())


if __name__ == "__main__":
    unittest.main()
