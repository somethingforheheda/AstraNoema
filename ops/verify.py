"""Read the public readiness indicator without credentials or note content."""

import argparse
import json
from urllib.parse import urlsplit
from urllib.request import ProxyHandler, build_opener


def verify(origin):
    url = urlsplit(origin)
    if (url.scheme not in {"http", "https"} or not url.hostname or url.username is not None
            or url.path not in ("", "/") or url.query or url.fragment):
        raise ValueError("Expected one site origin")
    endpoint = origin.rstrip("/") + "/mode.json"
    with build_opener(ProxyHandler({})).open(endpoint, timeout=10) as response:
        if response.geturl() != endpoint or response.headers.get("X-Boundless-Engine") != "rust":
            raise ValueError("Unexpected service or redirect")
        mode = json.load(response)
    if mode.get("team") is not True or mode.get("ready") is not True or mode.get("lab") is not False:
        raise ValueError("Workspace not initialized or in lab mode")
    print("AstraNoema ready (Rust)")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("origin", nargs="?", default="http://127.0.0.1:29664")
    verify(parser.parse_args().origin)


if __name__ == "__main__":
    main()
