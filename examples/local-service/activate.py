#!/usr/bin/env python3
"""Activate a prepared OVH release and verify the restarted service."""

import argparse
import fcntl
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time


class Service:
    def __init__(self, manager, target):
        self.target = target
        self.launchd = manager == "launchd"

    def pid(self):
        if self.launchd:
            result = subprocess.check_output(
                ["launchctl", "print", self.target], text=True, timeout=5,
            )
            match = re.search(r"^\tpid = (\d+)$", result, re.MULTILINE)
            return int(match[1]) if match else 0
        result = subprocess.check_output(
            ["systemctl", "--user", "show", "--property=MainPID", "--value", self.target],
            text=True, timeout=5,
        )
        return int(result.strip())

    def restart(self, pid, timeout, rollback):
        if self.launchd:
            action = ["kill", "SIGTERM"] if pid else ["kickstart"]
            command = ["launchctl", *action, self.target]
        else:
            if rollback:
                # A bad release can exhaust systemd's start allowance.
                subprocess.run(
                    ["systemctl", "--user", "reset-failed", self.target],
                    check=True, timeout=5,
                )
            command = ["systemctl", "--user", "restart", self.target]
        subprocess.run(command, check=True, timeout=timeout)


def point_link(current, release):
    with tempfile.TemporaryDirectory(dir=current.parent) as temp:
        prepared = Path(temp) / "current"
        prepared.symlink_to(release)
        prepared.replace(current)


def healthy(probe):
    try:
        return subprocess.run(
            probe, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=3,
        ).returncode == 0
    except subprocess.TimeoutExpired:
        return False


def restart_and_verify(service, probe, timeout, rollback=False):
    deadline = time.monotonic() + timeout
    try:
        old_pid = service.pid()
        service.restart(old_pid, timeout, rollback)
        while time.monotonic() < deadline:
            pid = service.pid()
            if pid and pid != old_pid and healthy(probe) and service.pid() == pid:
                return True
            time.sleep(0.25)
    except (OSError, ValueError, subprocess.SubprocessError):
        return False
    return False


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("current", type=Path, help="existing service symlink")
    parser.add_argument("release", type=Path, help="directory with ovh and web/")
    parser.add_argument("--manager", choices=["launchd", "systemd"], required=True)
    parser.add_argument("--service", required=True, help="service manager target")
    parser.add_argument("--origin", required=True, help="public HTTPS origin from config.toml")
    parser.add_argument("--port", type=int, default=7878, help="loopback browser port")
    parser.add_argument("--ready-timeout", type=int, default=120, help="seconds per restart attempt")
    args = parser.parse_args()
    if not args.current.is_symlink() or args.ready_timeout <= 0 or not 1 <= args.port <= 65535:
        parser.error("Provide an existing symlink, valid port and positive timeout")
    release = args.release.resolve()
    binary = release / "ovh"
    if not (binary.is_file() and os.access(binary, os.X_OK) and (release / "web").is_dir()):
        parser.error("The release must contain an executable ovh and its web/ directory")
    probe = ["/bin/sh", Path(__file__).with_name("check.sh"), args.origin, "--loopback", str(args.port)]
    service = Service(args.manager, args.service)
    with (args.current.parent / ".update.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        previous = args.current.readlink()
        point_link(args.current, release)
        if restart_and_verify(service, probe, args.ready_timeout):
            return
        point_link(args.current, previous)
        if restart_and_verify(service, probe, args.ready_timeout, rollback=True):
            parser.exit(1, "New release did not become ready. Previous release restarted and verified.\n")
        parser.exit(2, "Previous release selected. Restart or readiness failed. Check service logs.\n")


if __name__ == "__main__":
    main()
