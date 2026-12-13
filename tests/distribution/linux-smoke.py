"""Probe a compiled OVH in a network-isolated Linux container."""
import hashlib
import json
import os
from pathlib import Path
import selectors
import signal
import subprocess
import tempfile
import urllib.request

ASSETS = [
    "manifest.webmanifest", "icons/ovh-180.png", "icons/ovh-192.png", "icons/ovh-512.png",
    "index.html", "client.js", "client.css", "worklet.js", "ASSET-LICENSES.txt",
    "vad/silero_vad_v6.3.onnx", "ort/ort-wasm-simd-threaded.mjs",
    "ort/ort-wasm-simd-threaded.wasm",
    *[f"earcons/{name}.wav" for name in ["ready", "lost", "restored", "standby", "wake"]],
]
with tempfile.TemporaryDirectory(prefix="ovh-headless-") as temporary:
    root = Path(temporary)
    project = root / "project"
    home = root / "config"
    project.mkdir()
    home.mkdir()
    (home / "config.toml").write_text('config_version=1\n[profile.live]\nadapter="fake"\n')
    previous = None
    for _ in range(2):
        child = subprocess.Popen(
            ["/opt/ovh/ovh", "--home", str(home), "--port", "0"],
            cwd=project, env={"HOME": temporary, "PATH": "/nonexistent"},
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
        )
        try:
            with selectors.DefaultSelector() as selector:
                selector.register(child.stdout, selectors.EVENT_READ)
                assert selector.select(15), "Compiled Linux start timed out"
            url = child.stdout.readline().strip()
            assert url.startswith("http://127.0.0.1:"), child.stderr.read() if child.poll() is not None else url
            def get(path):
                with urllib.request.urlopen(url + path, timeout=5) as response:
                    assert response.status == 200
                    return response.read()
            snapshot = json.loads(get("v1/session"))
            session = snapshot["session"]["id"]
            assert previous is None or session == previous, "Restart lost session"
            previous = session
            assert "/v1/session" in json.loads(get("v1/openapi.json"))["paths"]
            for asset in ASSETS:
                actual = get("" if asset == "index.html" else asset)
                expected = (Path("/opt/ovh/web") / asset).read_bytes()
                assert actual and hashlib.sha256(actual).digest() == hashlib.sha256(expected).digest(), asset
            child.send_signal(signal.SIGTERM)
            assert child.wait(timeout=10) == 0
            assert os.stat(home / "state/runtime.sqlite").st_mode & 0o777 == 0o600
        finally:
            if child.poll() is None:
                child.kill()
                child.wait(timeout=5)
print("Headless compiled Linux smoke passed: loopback, all assets, durable restart, SIGTERM")
