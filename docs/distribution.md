# Standalone distributions and inactive CI

OVH ships as one Bun-compiled program per platform, with the web client, Silero
model, ONNX Runtime WASM, tones and asset notices in the adjacent `web/` directory.
The installed machine needs no Bun, Node, package manager or display to start the
server. The browser remains the microphone and speaker client. Real providers and
agents still require their own configuration, credentials and executables.

## Build and verify locally

Use Bun 1.4.5, Python 3.9 or later, `gitleaks` and `oasdiff` for the local gate.

```sh
bun install --frozen-lockfile
bun run build:distribution
bun run check
```

`build:distribution` builds all four targets by default. Select one with
`--target=darwin-arm64`, `--target=darwin-x64`, `--target=linux-x64`,
`--target=linux-arm64` or `--target=native`. Cross compilation may download the
pinned Bun runtime for another platform. The x64 builds use Bun's baseline CPU
target. Linux packages target glibc, not Alpine/musl. The Linux smoke uses Debian
Bookworm. No macOS signing or notarization is configured.

Artifacts under `dist/distribution/`:

| Target              | Archive                   | Checksum                         |
| ------------------- | ------------------------- | -------------------------------- |
| macOS Apple Silicon | `ovh-darwin-arm64.tar.gz` | `ovh-darwin-arm64.tar.gz.sha256` |
| macOS Intel         | `ovh-darwin-x64.tar.gz`   | `ovh-darwin-x64.tar.gz.sha256`   |
| Linux x64           | `ovh-linux-x64.tar.gz`    | `ovh-linux-x64.tar.gz.sha256`    |
| Linux arm64         | `ovh-linux-arm64.tar.gz`  | `ovh-linux-arm64.tar.gz.sha256`  |

Each archive has `ovh` and `web/` at its root. Keep them together when moving an
installation. Asset lookup follows the real executable, including through the
installer or Homebrew symlink. Build metadata and source files are not packaged.
The web client (React, Tailwind) is bundled into `client.js` and `client.css`, and the
licence texts of the bundled packages are appended to `ASSET-LICENSES.txt`.
The model and WASM bytes are checked against `apps/web/assets.lock.json` before
packaging. Runtime asset requests do not download models from a CDN.

The local gate builds the native archive and runs the distribution integration
tests. They extract into a temporary directory, start from an unrelated project
with an isolated home, fake provider and no Bun on `PATH`, then check the session,
OpenAPI, all thirteen asset routes byte for byte, state persistence after restart
and clean SIGTERM exit. The installer test downloads from a loopback release
fixture, runs the installed symlink and rejects a changed checksum without
changing the existing installation. These tests make no paid calls.

To smoke an archive separately:

```sh
bun scripts/distribution-smoke.ts dist/distribution/ovh-darwin-arm64.tar.gz
```

For the headless Linux acceptance, run the integration probe inside a container
with `--network=none`. It starts the compiled Linux executable and makes HTTP
requests on the container's own loopback interface. See
`tests/distribution/Dockerfile` and `tests/distribution/linux-smoke.py`:

```sh
# arm64 host (use --target=linux-x64 on an x64 host):
bun run build:distribution --target=linux-arm64
docker build -f tests/distribution/Dockerfile -t ovh-distribution-smoke .
docker run --rm --network=none ovh-distribution-smoke
```

The image build needs network only to obtain its base image. The test container
contains Python for the probe, the packaged executable and its sidecars. It has
no source checkout, Bun installation, provider credentials or display server.

## Install the command from a local archive

After building for your machine, extract the archive to a permanent directory.
For example, on macOS Apple Silicon, from the checkout:

```sh
mkdir -p "$HOME/.local/lib/ovh" "$HOME/.local/bin"
tar -xzf dist/distribution/ovh-darwin-arm64.tar.gz -C "$HOME/.local/lib/ovh"
ln -s "$HOME/.local/lib/ovh/ovh" "$HOME/.local/bin/ovh"
export PATH="$HOME/.local/bin:$PATH"
ovh --help
```

Use the archive matching your platform. Choose an empty installation directory
and an unused symlink path. Keep `web/` beside the executable and persist the
PATH entry in your shell configuration. This local installation needs no release
or installer download. To use the source checkout instead, run `bun link` in
`apps/cli` and add `$HOME/.bun/bin` to PATH. That option needs Bun and the built
checkout to remain available. Continue with the [voice and agent quickstart](../README.md).

## Installer and Homebrew template

No release has been created by this change. After a separately approved release,
upload each archive with its matching `.sha256` file. Download and inspect
`install/ovh-installer.sh`, then run:

```sh
sh install/ovh-installer.sh --version v0.1.0
# Or explicitly choose the latest published release:
sh install/ovh-installer.sh --version latest --prefix "$HOME/.local"
```

The installer detects macOS/Linux and arm64/x64, downloads from
`oborchers/open-voice-harness` GitHub Releases and verifies SHA-256 before
extracting or modifying an installation. It installs to
`<prefix>/lib/ovh/<archive-sha256>/` and links `<prefix>/bin/ovh`. It does not
write OVH configuration or state. Add `<prefix>/bin` to `PATH` yourself. Existing
content-addressed installations remain available for rollback. Checksums protect
against corrupted downloads, not a compromised release publisher.

`OVH_INSTALL_PREFIX` changes the default prefix. `OVH_RELEASE_ROOT` selects a
release mirror over HTTPS. HTTP is accepted only for localhost/127.0.0.1 fixture
servers. GitHub redirects retain HTTPS.

`packaging/homebrew/ovh.rb` is a template, not an installed formula or tap. Replace
`VERSION` and all four SHA256 placeholders with values from an approved release,
then run Homebrew audit and its formula test in the separately approved tap. It
keeps the executable and sidecars in `libexec` and exposes an `ovh` symlink.
There is no package publication, tag, release or tap in this increment.

## GitHub Actions templates, inactive

The YAML files live in `.github/workflows-disabled/`. GitHub does not load
workflows from that directory. There are no active files under
`.github/workflows/`. The local `bun run check` and committed pre-push hook remain
the delivery gate.

`check.yml` prepares one `ubuntu-latest` job for pull requests and pushes to main.
It caches Bun, lockfile-keyed workspace dependencies and the two gate tools. It
uses concurrency cancellation for older runs on the same ref. It runs the same
`bun run check`, including the compiled native smoke. There are no macOS PR
runners. The target is under five minutes with warm caches. This is a target,
not a measured GitHub runtime because the workflow is inactive. Cold Go tool
installation and downloads can take longer. A ten-minute timeout bounds the job.

`platform-builds.yml` runs only on `v*` tags or manual dispatch. It cross-compiles
the four targets, smokes on native arm64 macOS and native Linux runners, then
uploads archives and checksum files as workflow artifacts. The macOS Intel build
is cross-compiled on the arm64 runner and is not executed there. The workflow has
read-only repository permissions and cannot create releases or publish packages.
All third-party actions are pinned to commit SHAs, with their source tags in
comments. The check pins Go to 1.27.4.

Activation requires the maintainer's separate approval. After approval, move the two
reviewed YAML files into `.github/workflows/`, validate with `actionlint`, and
check runner availability and the first measured check duration. Creating tags,
releasing artifacts, setting up a tap and changing repository settings each
remain separate actions requiring approval.

For persistent operation, see the [local service and Cloudflare Tunnel guide](local-service.md).

## Start one server

Run `ovh` from an extracted installation, or `bun run ovh` in a developer checkout
(after `bun install --frozen-lockfile` and `bun run build`). Both start the server
and serve the web interface, verify the matching web build and print its URL.
Use `ovh --open` or `bun run ovh --open` to open the browser too. Without `--open`,
startup works on headless machines. If browser launch fails, open the printed URL
manually. Existing options such as `--home`, `--profile` and `--port` still apply.

Each canonical home owns one `server.lock`, containing the process ID, actual
port and listener address. A second start, including through a directory symlink,
exits with an error and the existing address before opening the database. With
`--open` it also opens that existing server. Different homes can run independently
with different ports. Do not configure separate homes to share a database.

Normal shutdown releases the lock. After a crash or SIGKILL, the next start
reclaims a dead owner's lock. CLI startup also probes the recorded loopback
listener with a one-second timeout and an instance identity to detect a reused
process ID or a foreign service. A timeout preserves ownership. Only a refused
connection or a response without the matching instance identity permits recovery. A server still starting without a published
address stays protected. A listener bound only to a non-loopback address stays
protected while its process exists. The synchronous library `start` checks process
liveness conservatively; the asynchronous `launch` adds the loopback probe.
Network filesystems shared between hosts are outside this lock's scope.

The home lock protects server ownership of state. Separately, each session allows
one active browser audio client. A newer browser replaces the previous audio
client with `client_replaced`. Opening an existing server does not start another
server and does not change this browser takeover rule. Platform browser launch
supports macOS, Linux and Windows; the shipped archives currently cover macOS and
Linux only.
