"""Launch or update the AstraNoema Compose service on this Docker host."""

import argparse
import os
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--init", action="store_true", help="Set up an owner interactively on a new, empty volume")
    parser.add_argument("--ai", action=argparse.BooleanOptionalAction, help="Enable or disable the private AI worker")
    parser.add_argument("--no-build", action="store_true", help="Use the matching prebuilt image")
    args = parser.parse_args()
    env = os.environ.copy()
    if args.ai is not None:
        env["BOUNDLESS_TEAM_TARGET"] = "team-ai" if args.ai else "team"

    def compose(*args):
        subprocess.run(["docker", "compose", *args], check=True, cwd=ROOT, env=env)

    compose("config", "--quiet")
    if not args.no_build:
        compose("build", "team")
    if args.init:
        compose("run", "--rm", "--no-deps", "team", "init")
    compose("up", "-d", "--no-build", "--wait", "team")
    compose("exec", "-T", "team", "team-container", "health")


if __name__ == "__main__":
    main()
