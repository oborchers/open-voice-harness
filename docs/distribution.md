# Standalone distributions and GitHub Actions

OVH ships as one Bun-compiled program per platform, with the web client, Silero
model, ONNX Runtime WASM, tones and asset notices in the adjacent `web/` directory.
The installed machine needs no Bun, Node, package manager or display to start the
server. The browser remains the microphone and speaker client. Real providers and
agents still require their own configuration, credentials and executables.

## Build and verify locally

Use Bun 1.4.5. See the [contribution guide](../CONTRIBUTING.md#full-verification)
for the local gate's prerequisites.

```sh
bun install --frozen-lockfile
bun run build:distribution --target=native
bun run test:distribution
```

`build:distribution` builds all four targets by default. Select one with
`--target=darwin-arm64`, `--target=darwin-x64`, `--target=linux-x64`,
`--target=linux-arm64` or `--target=native`. Cross compilation may download the
pinned Bun runtime for another platform. The x64 builds use Bun's baseline CPU
target. The Linux smoke uses Debian Bookworm. No macOS signing or notarization
is configured.

Artifacts under `dist/distribution/`:

| Target              | Archive                   | Checksum                         |
| ------------------- | ------------------------- | -------------------------------- |
| macOS Apple Silicon | `ovh-darwin-arm64.tar.gz` | `ovh-darwin-arm64.tar.gz.sha256` |
| macOS Intel         | `ovh-darwin-x64.tar.gz`   | `ovh-darwin-x64.tar.gz.sha256`   |
| Linux x64 (glibc)   | `ovh-linux-x64.tar.gz`    | `ovh-linux-x64.tar.gz.sha256`    |
| Linux arm64 (glibc) | `ovh-linux-arm64.tar.gz`  | `ovh-linux-arm64.tar.gz.sha256`  |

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
and clean SIGTERM exit. A curl fixture verifies GitHub download URLs and
redirect restrictions. Local archive tests exercise the same checksum and
install steps and verify that a mismatch leaves the existing command pointing
at the previous installation. These tests make no paid calls.

To smoke an archive separately:

```sh
bun scripts/distribution-smoke.ts dist/distribution/ovh-darwin-arm64.tar.gz
```

For the headless Linux acceptance, run the integration probe inside a container
with `--network=none`. The probe runs the installer with a local archive and
its checksum. It starts the installed command and makes HTTP
requests on the container's own loopback interface. See
`tests/distribution/Dockerfile` and `tests/distribution/linux-smoke.py`:

```sh
# arm64 host (use --target=linux-x64 on an x64 host):
bun run build:distribution --target=linux-arm64
docker build -f tests/distribution/Dockerfile -t ovh-distribution-smoke .
docker run --rm --network=none ovh-distribution-smoke
```

The image build needs network only to obtain its base image. The test container
contains Python, the installer and the local archives with their checksums. It
has no Bun installation, provider credentials or display server.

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

## Installer and Homebrew formula

To install the latest published release, use the
[README install command](../README.md#install-and-start).
To pin a specific version, use the installer from that release and pass its tag:

```sh
curl -fLSs https://github.com/oborchers/open-voice-harness/releases/download/v0.1.0/ovh-installer.sh -o ovh-installer.sh
sh ovh-installer.sh --version v0.1.0
```

For offline installation, keep the platform archive and its matching `.sha256`
file in the same directory:

```sh
sh install/ovh-installer.sh --archive dist/distribution/ovh-darwin-arm64.tar.gz
```

The installer detects macOS or Linux and arm64 or x64. The Linux archives
require glibc. Alpine Linux uses musl and is outside the supported targets.
Downloads start at
`oborchers/open-voice-harness` GitHub Releases. Redirects use HTTPS and stay
within that release path or GitHub's release asset hosts. The installer verifies
SHA-256 before extraction and prepares the executable and web assets together.
It installs them at `<prefix>/lib/ovh/<archive-sha256>/` and switches
`<prefix>/bin/ovh` in one filesystem rename. The installer prints which directory
to add to `PATH`. Use `--prefix` or `OVH_INSTALL_PREFIX` to choose another
installation directory. It records an installer receipt and keeps the current
installation and one previous installer-managed version. A later run removes
abandoned staging directories. OVH configuration
and state stay in the OVH home.
Checksums detect corrupted downloads. The GitHub release remains the source of trust.

The Homebrew formula is prepared for the existing `oborchers/tap`. Render
`Formula/ovh.rb` with the release tag and the directory holding all four archives
and their checksums. The renderer verifies every archive and pins its checksum
and URL to that version.

```sh
mkdir -p tap/Formula
python3 packaging/homebrew/render-formula.py v0.1.0 dist/distribution > tap/Formula/ovh.rb
```

For a local installation test, pass `--local` to render file URLs and put the
formula in a local test checkout. Homebrew installs the binary and the web
directory together in `libexec`. Once the maintainer has published the formula to
`oborchers/tap`, users can install it with `brew install oborchers/tap/ovh`.

### Updates

`ovh` looks for a newer release on GitHub in the background when it starts, and
then at most once a day. It never waits for the answer and stays silent when
GitHub cannot be reached. The last answer is kept in the OVH home, so a restart
on the same day asks nothing.

When a newer release is known, the start page of the app shows its version, a
link to the release notes and the update command. Run that command on the
computer that runs OVH, not on the phone or browser you read it on. Dismissing
the line hides it in that browser until the next release. It never appears
during a call. `ovh` also prints one line at an interactive terminal.

**Settings > Updates** shows the version running on the server. If GitHub has a
newer release, the page shows the matching update instructions. The server
checks when the page opens and reuses the result for an hour. Turn off
**Check for updates** to stop all these requests and notices across browsers and
server restarts. The running version stays visible if GitHub cannot be reached.

Run `ovh update` through the active command installed by the archive installer.
It downloads and verifies the latest release before changing the command link.
If the download or verification fails, resolve the reported error and retry.
The installed executable remains available.

For Homebrew, `ovh update` prints `brew upgrade --formula oborchers/tap/ovh`.
A source checkout shows its Bun install and build commands. For a manually
extracted archive, use the same archive or service activation procedure you used
to install it. If an older official archive has no receipt or update command,
run the [README installer command](../README.md#install-and-start) again with
the original prefix.

Restart OVH with the same startup command or service after upgrading to load
the new version. Keep using the same OVH home to reopen your conversations.
The first access by the new version, a server start or a token command, saves
a database backup before it upgrades an older database.
An update does not restore data. To return to older data, see
[restore old data after an update](restore-after-update.md). See the
[service guide](local-service.md#update-and-restart).

## GitHub Actions

[Runtime checks](../.github/workflows/check.yml) runs the full `bun run check`
in parallel parts on `ubuntu-latest` for pull requests and pushes to main.
Four integration shards include the native standalone smoke test on Linux.
Their coverage merges with unit coverage before checking every production module.
The required `check (ubuntu-latest)` job succeeds only when all parts pass.
Use `bun run check:fast` locally. The full gate still runs locally if you
enable the [optional pre-push hook](../CONTRIBUTING.md#optional-pre-push-hook).

The workflow caches Bun, lockfile-keyed workspace dependencies and the two gate
tools separately for each operating system and architecture. It cancels older
runs on the same ref. Each part has its own timeout, including seven minutes
for each integration shard and twelve for each of the four browser shards. A run with empty caches
also downloads and builds the gate tools. Both kinds of shard are filled by measured seconds per
test file, listed in [check-shards.ts](../scripts/check-shards.ts). A file without an entry still
runs. Update the list from the job logs when one shard runs clearly longer than the others.

[Platform builds and release](../.github/workflows/platform-builds.yml) starts
when the maintainer pushes a stable `vMAJOR.MINOR.PATCH` tag on a commit in
`main`. The tag is the approval to publish. Before pushing it:

1. Apply the [listening criteria](release-listening-checklist.md). Record the
   affected scenes and results, or why no listening check is needed.
2. Update the version in the root package, CLI package and Claude plugin metadata.
3. Add a nonempty `## vMAJOR.MINOR.PATCH` section to [CHANGELOG.md](../CHANGELOG.md).
   Use level-three headings for subsections. GitHub uses the matching section as
   the release notes. Before building, the workflow confirms that the commit is
   on `main`, the tag matches the root package and Claude plugin versions, and
   the changelog section exists.

The build jobs compile and start all four archives on native runners, including
Intel macOS on `macos-15-intel`. Both Linux jobs also exercise the installer and
compiled archive in a container with `--network=none`. For tagged archives,
`ovh --version`, the MCP server identity and `/healthz` report the version
embedded from the tag. Source checkouts and untagged builds use the version in
the root package.

A Linux job that runs the official Homebrew container verifies the four archive
checksums, runs Homebrew style and audit, then installs and tests the generated
formula with the `linux-x64` archive. The macOS archives are built and started
on macOS runners; no macOS job tests the formula. It loads the
candidate archive into a temporary Homebrew download cache so the formula keeps
its final GitHub URL. The job saves the tested formula as the
`homebrew-formula` workflow artifact.

A manual run of the workflow ("Run workflow" with an existing version such as
`v0.12.0`) rehearses all of these checks without a tag and skips the release job.

After those checks, the release job attests the four archives. It uploads four
archives, four checksum files and `ovh-installer.sh` to a draft. It verifies
all nine files before making the release public. If an upload fails, rerunning
the failed job replaces the draft's assets and verifies them again. Only the
release job has write permissions. Actions are pinned to full commit hashes.

To verify a downloaded archive from version `v0.1.0`, use the GitHub CLI:

```sh
gh attestation verify ovh-darwin-arm64.tar.gz \
  --repo oborchers/open-voice-harness \
  --signer-workflow oborchers/open-voice-harness/.github/workflows/platform-builds.yml \
  --source-ref refs/tags/v0.1.0
```

Use your platform's archive and the tag it came from. GitHub supports
attestations for public repositories and eligible private repositories.
See the [GitHub attestation requirements](https://docs.github.com/en/actions/how-tos/secure-your-work/use-artifact-attestations/use-artifact-attestations).

After publication, verify the nine assets. With maintainer approval, use the
`homebrew-formula` artifact to open an update for `Formula/ovh.rb` in
`oborchers/homebrew-tap`. An automated tap pull request would need a separate
credential with access to that repository.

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
