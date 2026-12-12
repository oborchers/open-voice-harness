"""Offline regression tests for the deployment examples."""

import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time
import unittest


EXAMPLES = Path(__file__).resolve().parents[2] / "examples" / "local-service"


class ServiceTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.log = self.root / "job.log"
        self.runner = [sys.executable, EXAMPLES / "run.py", "--log", self.log]

    def command(self, name, source):
        path = self.root / name
        path.write_text("#!/bin/sh\nset -eu\n" + source)
        path.chmod(0o700)
        return path

    def test_missing_secret_keeps_child_down(self):
        resolver = self.command("resolver", "echo resolver-diagnostic >&2\nexit 1")
        result = subprocess.run(
            [*self.runner, "--require", "CREDENTIAL", "--secret-command", resolver,
             "--", sys.executable, "-c", "print('child ran')"],
            env={"CREDENTIAL": ""}, capture_output=True, timeout=5,
        )
        self.assertEqual(result.returncode, 78)
        self.assertEqual(result.stderr, b"")
        self.assertEqual(self.log.read_text(), "Required credential unavailable: CREDENTIAL\n")

    def test_slow_resolver_fails_closed(self):
        resolver = self.command("resolver", "exec sleep 10")
        result = subprocess.run(
            [*self.runner, "--require", "CREDENTIAL", "--secret-command", resolver,
             "--secret-timeout", "1", "--", sys.executable, "-c", "print('child ran')"],
            env={"CREDENTIAL": ""}, capture_output=True, timeout=5,
        )
        self.assertEqual(result.returncode, 78)
        self.assertEqual(self.log.read_text(), "Required credential unavailable: CREDENTIAL\n")

    def test_resolved_and_inherited_values_reach_child(self):
        resolver = self.command("resolver", '[ "$1" = RESOLVED ] && printf "one\\n"')
        result = subprocess.run(
            [*self.runner, "--require", "RESOLVED", "--require", "INHERITED",
             "--secret-command", resolver, "--", sys.executable, "-c",
             "import os; assert os.environ['RESOLVED'] == 'one'; "
             "assert os.environ['INHERITED'] == 'two'; print('started')"],
            env={"INHERITED": "two"}, timeout=5,
        )
        self.assertEqual(result.returncode, 0)
        self.assertEqual(self.log.read_text(), "started\n")
        self.assertEqual(self.log.stat().st_mode & 0o777, 0o600)

    def test_log_rotates_with_exact_byte_bound_across_restarts(self):
        for byte in ("a", "b"):
            subprocess.run(
                [*self.runner, "--log-bytes", "10", "--", sys.executable, "-c",
                 f"import sys; sys.stderr.write({byte!r} * 25)"],
                check=True, timeout=5,
            )
        self.assertEqual(self.log.read_bytes(), b"b" * 10)
        self.assertEqual(self.log.with_name("job.log.1").read_bytes(), b"b" * 10)

    def test_stop_reaches_child_and_preserves_its_final_log(self):
        source = """import signal

def stop(*args):
    print("stopped", flush=True)
    raise SystemExit(0)

signal.signal(signal.SIGTERM, stop)
print("ready", flush=True)
signal.pause()
"""
        with subprocess.Popen([*self.runner, "--", sys.executable, "-c", source]) as child:
            try:
                deadline = time.monotonic() + 5
                while not self.log.exists() or "ready" not in self.log.read_text():
                    self.assertLess(time.monotonic(), deadline)
                    time.sleep(0.01)
                child.send_signal(signal.SIGTERM)
                self.assertEqual(child.wait(timeout=5), 0)
            finally:
                if child.poll() is None:
                    child.terminate()
                    child.wait(timeout=5)
        self.assertEqual(self.log.read_text(), "ready\nstopped\n")

    def activate(self, situation):
        fixture = self.root / situation
        current = fixture / "current"
        releases = [fixture / name for name in ("previous", "candidate")]
        for release in releases:
            release.mkdir(parents=True)
            (release / "web").mkdir()
            (release / "ovh").write_text(release.name)
            (release / "ovh").chmod(0o700)
        current.symlink_to(releases[0])
        (fixture / "pid").write_text("100")
        self.command("systemctl", """
case "$2" in
    show) cat "$FIXTURE/pid" ;;
    reset-failed) echo reset-failed >> "$FIXTURE/trace" ;;
    restart)
        release=$(cat "$FIXTURE/current/ovh")
        echo "$release" >> "$FIXTURE/trace"
        case "$release:$SITUATION" in
            candidate:same-pid) exit 0 ;;
            previous:failed-rollback) exit 1 ;;
        esac
        pid=$(cat "$FIXTURE/pid")
        echo "$((pid + 1))" > "$FIXTURE/pid"
        ;;
    *) exit 99 ;;
esac
""")
        self.command("curl", """
printf '%s\n' "$@" >> "$FIXTURE/requests"
release=$(cat "$FIXTURE/current/ovh")
case "$release:$SITUATION" in
    candidate:unhealthy|candidate:failed-rollback) printf '\n500' ;;
    *) printf '<a href="/auth/login">Sign in</a>\n401' ;;
esac
""")
        command = [
            sys.executable, EXAMPLES / "activate.py", current, releases[1],
            "--manager", "systemd", "--service", "ovh.service",
            "--origin", "https://voice.example.org", "--ready-timeout", "1",
        ]
        result = subprocess.run(
            command, capture_output=True, text=True, timeout=5,
            env={"PATH": str(self.root) + os.pathsep + os.defpath,
                 "FIXTURE": str(fixture), "SITUATION": situation},
        )
        probe_args = (fixture / "requests").read_text()
        self.assertIn("Host: voice.example.org\n", probe_args)
        self.assertIn("http://127.0.0.1:7878/\n", probe_args)
        return result, current.resolve().name, (fixture / "trace").read_text().splitlines()

    def test_activation_waits_for_new_ready_process(self):
        result, release, trace = self.activate("healthy")
        self.assertEqual(result.returncode, 0)
        self.assertEqual(release, "candidate")
        self.assertEqual(trace, ["candidate"])

    def test_activation_restarts_previous_release_after_same_pid_or_failed_probe(self):
        for situation in ("same-pid", "unhealthy"):
            with self.subTest(situation=situation):
                result, release, trace = self.activate(situation)
                self.assertEqual(result.returncode, 1)
                self.assertIn("Previous release restarted and verified", result.stderr)
                self.assertEqual(release, "previous")
                self.assertEqual(trace, ["candidate", "reset-failed", "previous"])

    def test_failed_rollback_is_reported_as_unverified(self):
        result, release, trace = self.activate("failed-rollback")
        self.assertEqual(result.returncode, 2)
        self.assertIn("Restart or readiness failed", result.stderr)
        self.assertEqual(release, "previous")
        self.assertEqual(trace, ["candidate", "reset-failed", "previous"])

    def test_external_probe_accepts_only_the_expected_response(self):
        self.command("curl", 'printf "%s" "$RESPONSE"; exit "$CURL_STATUS"')
        command = ["/bin/sh", EXAMPLES / "check.sh", "https://voice.example.org"]
        for response, curl_status, expected in (
            ('<a href="/auth/login">Sign in</a>\n401', "0", 0),
            ("Access denied\n401", "0", 1),
            ('<a href="/auth/login">Sign in</a>\n200', "0", 1),
            ("\n303", "0", 1),
            ("", "7", 1),
        ):
            with self.subTest(response=response, curl_status=curl_status):
                result = subprocess.run(
                    command, capture_output=True, timeout=5,
                    env={"PATH": str(self.root) + os.pathsep + os.defpath,
                         "RESPONSE": response, "CURL_STATUS": curl_status},
                )
                self.assertEqual(result.returncode, expected)
                self.assertEqual(bool(result.stderr), bool(expected))


if __name__ == "__main__":
    unittest.main()
