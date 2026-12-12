#!/usr/bin/env python3
"""Run one foreground service with required credentials and two bounded log files."""

import argparse
import os
from pathlib import Path
import signal
import subprocess
import sys


class Log:
    def __init__(self, path, limit):
        self.path = path
        self.limit = limit
        self.previous = path.with_name(path.name + ".1")

    def write(self, data):
        data = memoryview(data)
        while data:
            size = self.path.stat().st_size if self.path.exists() else 0
            if size >= self.limit:
                self.path.replace(self.previous)
                size = 0
            chunk = data[:self.limit - size]
            fd = os.open(self.path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
            with os.fdopen(fd, "ab") as stream:
                stream.write(chunk)
            data = data[len(chunk):]


class MissingSecret(Exception):
    pass


def service_environment(required, resolver, timeout):
    environment = os.environ.copy()
    for name in required:
        value = environment.get(name, "")
        if resolver and not value.strip():
            try:
                value = subprocess.run(
                    [resolver, name], check=True, stdout=subprocess.PIPE,
                    stderr=subprocess.DEVNULL, text=True, timeout=timeout,
                ).stdout.removesuffix("\n")
            except (OSError, UnicodeError, subprocess.SubprocessError):
                raise MissingSecret(name) from None
        if not value.strip() or "\0" in value:
            raise MissingSecret(name)
        environment[name] = value
    return environment


def serve(command, environment, log):
    with subprocess.Popen(
        command, env=environment, stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
    ) as child:
        for signum in (signal.SIGINT, signal.SIGTERM):
            signal.signal(signum, lambda received, _: child.send_signal(received))
        try:
            while chunk := child.stdout.read1(65536):
                log.write(chunk)
        except OSError:
            child.terminate()
            raise
        status = child.wait()
    return status if status >= 0 else 128 - status


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--log", required=True, type=Path)
    parser.add_argument("--log-bytes", type=int, default=5 * 1024 * 1024)
    parser.add_argument("--require", action="append", default=[], metavar="ENV_NAME")
    parser.add_argument("--secret-command", metavar="ABSOLUTE_PATH")
    parser.add_argument("--secret-timeout", type=int, default=15, metavar="SECONDS")
    parser.add_argument("command", nargs=argparse.REMAINDER)
    args = parser.parse_args()
    command = args.command[1:] if args.command[:1] == ["--"] else args.command
    if not command or args.log_bytes <= 0 or args.secret_timeout <= 0:
        parser.error("Provide a command, positive log size and positive credential timeout")
    log = Log(args.log, args.log_bytes)
    try:
        try:
            environment = service_environment(args.require, args.secret_command, args.secret_timeout)
        except MissingSecret as error:
            log.write(f"Required credential unavailable: {error}\n".encode())
            return 78
        return serve(command, environment, log)
    except OSError as error:
        print(f"Service runner failed (OS error {error.errno}). Check the command and log path.",
              file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
