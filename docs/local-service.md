# Run OVH as a local service with Cloudflare Tunnel

Run the Open Voice Harness (OVH) and cloudflared as two services under your
user account. Cloudflare terminates public HTTPS and forwards requests to
`http://127.0.0.1:7878`. OVH handles Google OpenID Connect (OIDC) sign-in and
checks the account allowlist. The local REST and Model Context Protocol (MCP)
listener stays on `127.0.0.1:7879`.

## Prepare the service

Use Python 3.9 or later and curl for the service examples, a
standalone OVH archive for your platform, and an installed cloudflared. Get the
archive and its checksum from [GitHub Releases](https://github.com/oborchers/open-voice-harness/releases/latest)
or [build it locally](distribution.md#build-and-verify-locally). Run the setup
below from a checkout.
Keep the service files in your home directory so the service can run with
your local profile and agent credentials.

Set `ovh_archive` to the absolute path of a verified archive. Before extracting
it, make sure the destination `$ovh_state/releases/initial` is empty.

```sh
ovh_lib="$HOME/.local/lib/ovh-service"
ovh_state="$HOME/.local/state/ovh-service"
install -d -m 700 "$ovh_lib" "$ovh_state" "$ovh_state/project" \
  "$ovh_state/config/profiles/service" "$ovh_state/releases/initial"
install -m 600 examples/local-service/run.py examples/local-service/activate.py \
  examples/local-service/check.sh \
  examples/local-service/cloudflared.yml "$ovh_lib/"
install -m 600 examples/oidc-google.toml "$ovh_state/config/config.toml"
tar -xzf "$ovh_archive" -C "$ovh_state/releases/initial"
ln -s "$ovh_state/releases/initial" "$ovh_state/current"
```

Install your chosen `profile.toml` in `$ovh_state/config/profiles/service/`.
The service runs in `$ovh_state/project`. Set another working directory in
the OVH job if your agents should work in a particular project. Use full
executable paths for agents and secret commands, or provide a nonsecret
`PATH` in the job.

### Set up sign-in and routing

1. In Google Auth Platform, choose the **Internal** audience for your Workspace.
   Create a Web application client and register
   `https://voice.example.org/auth/callback` for your own hostname.
2. In the installed `config.toml`, set `public_url`, `client_id` and the
   verified email allowlist for your deployment. Keep `host = "127.0.0.1"`,
   `api_scope = "local"` and `mode = "oidc"`.
3. Create a remotely managed Cloudflare Tunnel. Add only the public browser
   hostname, with origin `http://127.0.0.1:7878`. Preserve the original Host
   header. Use OVH for authentication and leave Cloudflare Access off for this
   hostname. Keep the sign-in page and auth paths out of any custom edge cache.
   See the [Cloudflare setup guide](https://developers.cloudflare.com/tunnel/get-started/)
   and [origin settings](https://developers.cloudflare.com/tunnel/configuration/).
4. Configure [public request and sign-in limits](runtime-contract.md#deploy-with-google-workspace-and-cloudflare-tunnel)
   at Cloudflare. Keep inbound ports closed on the service host.

### Supply credentials to each job

Use these names when configuring the service's credential resolver. Set only
the variables needed by the selected profile and enabled services.

| Name                                             | Used for                                                                                                                               |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `OVH_OIDC_CLIENT_SECRET`                         | Google sign-in. Set `auth.oidc.client_secret_env` to this name, as in the example.                                                     |
| `OVH_OAUTH_ENCRYPTION_KEY`                       | Optional remote OAuth. Set `auth.remote_oauth.encryption_key_env` to this name and supply a 32-byte key encoded as unpadded base64url. |
| `OPENAI_API_KEY`                                 | OpenAI Live and profiles that reference it for task or summary requests.                                                               |
| `GEMINI_API_KEY`                                 | Gemini Live and profiles that reference it.                                                                                            |
| `DEEPSEEK_API_KEY`                               | DeepSeek requests in the client dispatcher example.                                                                                    |
| `BRAVE_API_KEY`                                  | Brave Search when configured with `env:BRAVE_API_KEY`.                                                                                 |
| `TUNNEL_TOKEN`                                   | Cloudflared's remotely managed tunnel. Pass it only to the cloudflared job.                                                            |
| `OP_SERVICE_ACCOUNT_TOKEN` or `OP_CONNECT_TOKEN` | Optional 1Password CLI authentication for the private credential resolver.                                                             |

Set the OpenID Connect client ID in `auth.oidc.client_id` in `config.toml`.
The server has no `OVH_OIDC_CLIENT_ID` environment setting. Remote OAuth
issues opaque tokens and encrypts the stored OAuth data. There is no
separate `OVH_OAUTH_SIGNING_KEY` setting. For custom
providers and tools, also resolve the exact names referenced by `env:NAME`
or selected in their environment configuration.

The examples ask for `OVH_OIDC_CLIENT_SECRET` and `TUNNEL_TOKEN` in separate
jobs. The variables may already contain resolved values from your process
launcher. For this setup, remove the `--secret-command` option and its argument
from the job. Keep credentials out of the service manager's shared environment.

To resolve credentials at startup, install two executable private commands
under `$ovh_lib`. Each command receives an environment variable name as its
only argument and prints the resolved value to stdout. Exit with a nonzero
status if a value is unavailable. The runner passes the value to the child
process through its environment. If the command fails, returns an empty value
or exceeds 15 seconds, the job exits before it starts OVH or cloudflared.
Use `--secret-timeout SECONDS` to change this deadline. Add
`--require ENV_NAME` to the OVH job for any further credentials your profile
needs at startup, and handle the name in its resolver.

For example, the following `ovh-secret` can read an item through the 1Password
CLI. It uses a reference and assumes the job already has an unattended way to
authenticate the CLI. Keep this script local and make it executable with mode
`700`.

```sh
#!/bin/sh
set -eu
case "$1" in
  OVH_OIDC_CLIENT_SECRET)
    exec /path/to/op read --no-newline 'op://VAULT/OVH-OIDC/client-secret'
    ;;
  *) exit 1 ;;
esac
```

Create `tunnel-secret` with its own lookup for `TUNNEL_TOKEN`. Cloudflared
reads that variable directly. Avoid placing credentials in arguments, the
unit files, profile values, or logs. See the [Cloudflare run parameters](https://developers.cloudflare.com/tunnel/reference/run-parameters/).

### Start on macOS with launchd

Copy the two [LaunchAgent templates](../examples/local-service/) to
`$HOME/Library/LaunchAgents`. In the copies, replace `PYTHON_PATH` and
`CLOUDFLARED_PATH` with absolute paths and `SERVICE_LIB` and `SERVICE_STATE`
with the expanded paths from setup. Validate both files with `plutil -lint`.

The foreground command for the Homebrew installation is:

```sh
"$(brew --prefix)/bin/ovh" --home "$ovh_state/config" --profile service --host 127.0.0.1 --port 7878 --no-open
```

In the LaunchAgent, replace `SERVICE_STATE/current/ovh` with that absolute
Homebrew executable path and put each argument in a separate string. Keep
`run.py` and its `--log SERVICE_STATE/ovh.log` option so it captures and
rotates the output. Keep secret values out of the plist and program arguments.
The credential resolver supplies them in the child process environment.

These jobs start when the user signs into macOS and run while that login
session exists. From that account, load OVH first.

```sh
ovh_domain="gui/$(id -u)"
ovh_jobs="$HOME/Library/LaunchAgents"
launchctl bootstrap "$ovh_domain" "$ovh_jobs/org.openvoiceharness.ovh.plist"
```

Check the origin as shown below, then load the tunnel.

```sh
launchctl bootstrap "$ovh_domain" "$ovh_jobs/org.openvoiceharness.tunnel.plist"
```

`launchctl print` shows the job state and its last exit status. Give it
`"$ovh_domain/org.openvoiceharness.ovh"` or
`"$ovh_domain/org.openvoiceharness.tunnel"`. If credentials are missing,
launchd retries at the interval configured in the template.

### Start on Linux with systemd

Copy `ovh.service` and `ovh-tunnel.service` from the
[service templates](../examples/local-service/) to `$HOME/.config/systemd/user`.
Adjust the Python and cloudflared paths if they differ on your system.

```sh
systemctl --user daemon-reload
systemctl --user enable --now ovh.service
```

Check the origin as shown below, then enable and start the tunnel.

```sh
systemctl --user enable --now ovh-tunnel.service
```

The units start with your systemd user manager. For boot without sign-in and
continued operation after logout, an administrator can enable lingering for
the service user with `loginctl enable-linger USER`. A missing credential
gives exit status 78. After restoring the credential, use
`systemctl --user start UNIT` for the failed unit. Other failures retry after
30 seconds. After five starts in five minutes, fix the failure and run
`systemctl --user reset-failed UNIT` before starting it again.

### Check the local origin

Check the browser listener directly on the service host:

```sh
curl --disable --noproxy '*' -fsS http://127.0.0.1:7878/healthz
```

Expect HTTP 200 and a single line such as `ok 0.1.0`. Release builds report
the version from their tag. Untagged builds report `0.0.0`. The probe uses
no cookies, login or provider calls. It returns HTTP 404 through the public
hostname and on the separate REST and MCP port.

Before starting the tunnel, send a request to the loopback browser port with
the public Host header. Substitute your own hostname.

```sh
curl --disable --noproxy '*' -i -H 'Host: voice.example.org' http://127.0.0.1:7878/
```

Expect HTTP 401 and the OVH sign-in page with a link to `/auth/login`.
This request needs no cookies or Google connection. After the tunnel is up,
verify the same response from outside the service host with the probe below.
From that host, check that the public route hides the local API and MCP paths.
Both requests should return HTTP 404.

```sh
for ovh_path in /v1/openapi.json /mcp; do
  curl --disable -sS -o /dev/null -w '%{http_code}\n' "https://voice.example.org$ovh_path"
done
```

## Update and restart

### Homebrew on macOS

After each upgrade, restart the LaunchAgent to load the new version. Run this
from the service account:

```sh
brew upgrade --formula oborchers/tap/ovh
launchctl kill SIGTERM "gui/$(id -u)/org.openvoiceharness.ovh"
curl --disable --noproxy '*' -fsS http://127.0.0.1:7878/healthz
```

Launchd starts the service again after it shuts down. Repeat the health check
once the new process starts and compare its version with the installed formula.
The Cloudflare Tunnel can stay running. The first access by a newer
version, a server start or a token command, saves a database backup before
it upgrades the database. See
[restore old data after an update](restore-after-update.md).

### Standalone archives

Deploy each code update as a new verified archive. For a build from source,
run the [distribution build](distribution.md#build-and-verify-locally) on the
target commit. Extract the archive into a new empty directory under
`$ovh_state/releases` and set `ovh_release` to that directory. Keep the
executable and its `web/` directory together. Build and extraction can happen
while the old service runs.

Use the activation command for every update. It switches the `current` symlink,
restarts OVH, and waits for a new process ID and a healthy sign-in page on
loopback. Set `--origin` to your public HTTPS origin, as in `config.toml`.
Use `--port` if you changed the loopback browser port from 7878. The tunnel
stays running. The config, project directory and database stay outside the
release directory.

**macOS**

```sh
python3 "$ovh_lib/activate.py" "$ovh_state/current" "$ovh_release" \
  --manager launchd --service "$ovh_domain/org.openvoiceharness.ovh" \
  --origin https://voice.example.org
```

The activation sends SIGTERM to the running job. Launchd starts it again
after OVH shuts down.

**Linux**

```sh
python3 "$ovh_lib/activate.py" "$ovh_state/current" "$ovh_release" \
  --manager systemd --service ovh.service --origin https://voice.example.org
```

The default readiness deadline is 120 seconds per restart. Set
`--ready-timeout SECONDS` to change it. If the restart or probe fails,
activation restores the previous symlink and restarts and checks that release.
Exit status 1 reports a verified rollback. Exit status 2 means the rollback
could not be verified. Check `ovh.log` and the service status. Keep the
previous release compatible with the state and configuration used for the update.
The rollback restores only the program. It does not undo a database upgrade
that the new release already ran, and an older release rejects a newer
database. To return to older data, follow
[restore old data after an update](restore-after-update.md).
After a successful activation, also check the public address from outside the
service host.

## Monitor from outside the service host

Put [`check.sh`](../examples/local-service/check.sh) on a separate host with
curl and a route to the public Internet. Run it against your public HTTPS
origin. It expects HTTP 401 with the OVH sign-in link and fails on a redirect,
a different response or a connection error. It sends no credentials and
starts no login transaction, conversation, or provider call.

Schedule the command in your external monitoring system. Require two
consecutive failures before sending an alert so a brief update does not trigger
one. For a basic mail check, install the following entries on a host with cron
and working outgoing mail. This sends mail for every failed probe. Use an inbox
you read and replace the placeholder hostname and script path.

```cron
MAILTO=operator@example.org
*/2 * * * * /bin/sh /path/to/check.sh https://voice.example.org
```

During a maintenance window, stop the tunnel and leave it stopped until the
monitor sends an alert. Start it again after checking the local origin. Run the
external check again and confirm that it exits successfully.

## Read bounded logs

The jobs combine stdout and stderr in `$ovh_state/ovh.log` and
`$ovh_state/tunnel.log`. Each keeps its current file and one previous file
(`.log.1`), at most 5 MiB each by default. Change `--log-bytes` in the
corresponding job to adjust that size. Use `tail -F` to follow the current file
through rotation. Keep production logging at a level that excludes credentials
and request headers.

## Disconnect in an emergency

Disable and stop the tunnel first. Confirm the public check fails and stop
any other connectors for this tunnel. Then disable and stop OVH. Disabling
both jobs keeps them down across the next login or boot.

**macOS**

```sh
launchctl disable "$ovh_domain/org.openvoiceharness.tunnel"
launchctl bootout "$ovh_domain/org.openvoiceharness.tunnel"
# Confirm the address is offline before proceeding.
launchctl disable "$ovh_domain/org.openvoiceharness.ovh"
launchctl bootout "$ovh_domain/org.openvoiceharness.ovh"
```

To resume, run `launchctl enable` for OVH, bootstrap it and verify its local
origin. Then enable and bootstrap the tunnel and verify it from outside.

**Linux**

```sh
systemctl --user disable --now ovh-tunnel.service
# Confirm the address is offline before proceeding.
systemctl --user disable --now ovh.service
```

To resume, run the two `enable --now` steps in the original startup order,
including the local origin check before restarting the tunnel.

## Test the examples offline

Run `python3 tests/local-service/test_service.py` from the checkout or run the
repository gate with `bun run check`. The tests use local fixtures for
credential failures, log rotation, shutdown, activation and the health probe.
