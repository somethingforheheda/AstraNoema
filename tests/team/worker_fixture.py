"""Run the real private AI routes inside pytest for tests that inject a model.

The Rust supervisor still owns HTTP, edits, reviews and the private sockets.
Only this lab launcher communicates its socket paths to the test thread.
"""

import json
import os
import sys
from pathlib import Path


if __name__ == "__main__":
    if "--mock" not in sys.argv or "--ai-worker" not in sys.argv:
        raise SystemExit("Test workspaces only")
    marker = Path(os.environ["ASTRANOEMA_TEST_LAUNCH"])
    paths = [sys.argv[sys.argv.index(flag) + 1] for flag in ("--socket", "--events")]
    marker.with_suffix(".tmp").write_text(json.dumps(paths))
    marker.with_suffix(".tmp").rename(marker)
    sys.stdin.buffer.read()


def serve(site, marker, stack):
    import threading
    import uvicorn
    from team.core import Site
    from team.worker import worker_app

    class ModelSite(Site):
        # Separate SQLite handles let a test seed data while the worker keeps
        # its normal write restrictions, even for a scripted model.
        @property
        def mock(self):
            return site.mock

        @property
        def model_slots(self):
            return site.model_slots

        @model_slots.setter
        def model_slots(self, value):
            site.model_slots = value

    socket, events = map(Path, json.loads(marker.read_text()))
    worker = ModelSite(site.root, origin=site.origin, lab=True)
    app = worker_app(worker, events)
    site.test_worker = worker
    site.trigger = worker.trigger
    # Tests drive the scheduler explicitly. The process suite checks startup,
    # background polling and shutdown with the actual worker executable.
    server = uvicorn.Server(uvicorn.Config(
        app, uds=str(socket), lifespan="off", ws="none", proxy_headers=False,
        access_log=False, log_level="warning", timeout_graceful_shutdown=2,
    ))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()

    @stack.callback
    def stop():
        server.should_exit = True
        thread.join(timeout=5)
        assert not thread.is_alive()
