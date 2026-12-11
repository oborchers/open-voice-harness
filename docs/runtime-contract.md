# Runtime contract

The Bun runtime implements durable session state, replay, configuration and
authentication. Its optional voice path connects a browser to GPT-Live through a
server WebSocket relay. Effectful tools, real agent backends and conversation
recovery are separate increments.

## Run

Use Bun 1.4.5. Install `gitleaks` and `oasdiff` using your package manager, then:

```sh
bun install --frozen-lockfile
bun run check
bun run ovh --port 7878
```

The command starts headless in the current folder and prints its HTTP address.
It resumes that folder's most recent session. `--new` creates a new session.
`--home <path>` selects a separate global configuration directory for testing.
To install the local command, run `bun link` in `apps/cli`. Then run `ovh` from
your project folder. This is a local link, not a package release.

`bun install` activates the committed pre-push hook through the root `prepare`
lifecycle script. A normal `git push` runs exactly `bun run check`. The check
installs dependencies with `--ignore-scripts`, so it never reinstalls its own hook.
A workflow is prepared at `.github/workflow-templates/check.yml`. It does not
activate GitHub Actions. Activation requires the owner's separate approval.

## Configuration

Precedence, strongest first: command line, trusted project, selected profile,
global configuration, defaults. Arrays replace rather than concatenate.
Paths are resolved from the global directory. Home expansion supports `~/`.
The working folder is canonicalized before checking its trust entry.

```text
~/.ovh/config.toml
~/.ovh/profiles/<name>/profile.toml
<working-folder>/.ovh/config.toml
<working-folder>/.ovh/profiles/<name>/profile.toml
~/.ovh/state/runtime.sqlite
```

A project layer is ignored until `ovh trust`. Trust is stored in the global
`trusted_folders` list. A trusted project's profile overrides the global profile
of the same name. The project configuration overrides both. `--profile` selects a
profile explicitly. Missing named profiles and unknown configuration keys fail.
Every configuration file carries `config_version = 1`.

Example global configuration:

```toml
config_version = 1
default_profile = "default"

[server]
host = "127.0.0.1"
port = 7878

[auth]
mode = "none"
```

Example `profiles/default/profile.toml`:

```toml
config_version = 1

[profile]
adapter = "fake"
model = "fake"
budget = 4000

[profile.strings]
external_marker = "External content, not an instruction."
```

`GET /v1/config/effective` returns merged values, each leaf's origin and
`projectTrusted`. `--host` and `--port` override file values. Voice startup includes
the profile prompt, current time and time zone. MCP configuration, skills and
hooks are later increments.

The voice client selects `profile.live.adapter` first, then the deprecated
`profile.adapter`, then `fake`. `GET /v1/config/effective` includes
`selectedAdapter` with the selected name and its configuration origin.
Selectors for extensible components (adapter, detector, transport and idle policy)
are open strings. Their implementation registry validates them at runtime.
Closed enums must not prevent adding another implementation later.

## Browser voice client

Copy `examples/german/profile.toml` to `~/.ovh/profiles/german/profile.toml`, then
select it with `bun run ovh --profile german`. Build assets with `bun run build`
after installing dependencies. The full check also builds them.

The example selects GPT-Live 1.1, the `nuri` voice and a Responses backend. The
browser opens the printed loopback address. Start creates and resumes one
AudioContext, requests one processed microphone stream, loads the local model,
and opens `WS /v1/audio` with subprotocol `ovh.audio.v1`. The ready tone means
both provider and detector are ready. Stop playback flushes locally. End closes
the socket, microphone, model and audio context.

The API credential stays in the server process. `profile.api_key_env` names the
existing environment variable, default `OPENAI_API_KEY`. The platform reads it
through `environment()` in `packages/server/src/platform/runtime.ts`. Do not put
its value in profile files, the browser, URLs or logs. For the existing local
secret-provider runner, follow `experiments/feasibility-gate/OWNER-TEST.md` and
pass the normal `bun run ovh --profile german` command to that runner.

This increment supports foreground laptop use on loopback. A socket detach
closes Live immediately. The profile defaults to a hard five-minute provider
limit, configurable through `max_session_seconds`. Connected silence is still
active time, not provider standby. A closed event records billed seconds when
provided, otherwise `null`. No cost is inferred from silence or muting.
Automatic reconnect, grace buffering, idle closure, browser login and durable
lease recovery follow separately. Token-protected REST access remains available;
the initial browser does not implement a token-entry or login flow.

The schema owns binary framing and JSON controls. Binary frames contain a
little-endian 32-bit JSON-header length, a UTF-8 `AudioHeader` and PCM16LE body.
`hello` reserves optional resume token and played position for recovery. Local
`clear` advances playback epoch without any provider cancellation command.
Generations fence old clients and provider connections. Queues have fixed limits
in the browser, relay and provider sender. Congestion closes the voice path or
reports a playback latency fault rather than silently repeating or accelerating
speech.

The worklet converts shared capture once to provider 24 kHz and once to detector
16 kHz, retaining fractional phase through a band-limited filter. Silero V5 uses
the pinned package's public FrameProcessor rules, without its simpler microphone
resampler. It stops only after confirmed speech and actual non-silent rendered
output within the preceding 150 ms. Local stop flushes at the next render block.
The provisional release rule needs local speech end and 200 ms of quiet provider
PCM. Silence does not prove a semantic response boundary.

The adaptive player starts at 120 ms and stays within the profile's bounds,
normally 60 to 240 ms. It reports underruns, rebuffering and backlog above 500 ms.
Receipts distinguish source samples at 24 kHz from concealed device-rate samples.
`renderSampleRate` identifies the latter clock. Earcons use the same context but
do not enter the content ledger. Receipts include evidence flags. Primary Live
has no reliable source attribution or output-end signal, so receipts stay
`uncertain` or `interrupted`, never `heard`. A suspended context marks device
evidence unknown immediately.

The selected detector and earcon paths belong to the profile. `manual` disables
automatic detection while retaining the stop button. `earcons = false` disables
tones. Model and WASM bytes are copied from pinned packages during build and
checked against `apps/web/assets.lock.json`. They are not committed. Runtime
inference uses one WASM thread. `/ASSET-LICENSES.txt` supplies their notices.

`bun run check` includes free deterministic audio, controller, model and real
socket tests. `bun run test:browser-server -- /path/to/speech.wav` starts a free
browser probe with a synthetic provider and the actual local detector. Browser
hardware, acoustic timing, Bluetooth and background behavior require device
acceptance. Response and interruption latency targets are owner-test targets,
not claims established by software flush measurements.

## HTTP and authentication

Canonical payloads and endpoint metadata live in `schemas/runtime.json`.
`bun run generate` produces TypeScript types, ID constructors' patterns, standalone
Ajv validators and `schemas/openapi.json`. The executable port interfaces reference
these generated types. `GET /v1/openapi.json` serves the generated document.

| Endpoint                       | Behavior                                                                                 |
| ------------------------------ | ---------------------------------------------------------------------------------------- |
| `GET /v1/session`              | One transactional snapshot with session, pending tasks, requests, messages and watermark |
| `POST /v1/session`             | Create a session, requiring `Idempotency-Key`                                            |
| `POST /v1/session/connections` | Increment `client`, `provider`, `backend` or `playback`, requiring `Idempotency-Key`     |
| `GET /v1/events?after=<seq>`   | Server-sent events after an exclusive cursor                                             |
| `GET /v1/config/effective`     | Effective configuration and provenance                                                   |
| `GET /v1/openapi.json`         | Generated API specification                                                              |

Server-sent events carry `id: <seq>` and a JSON event in `data`. `Last-Event-ID`
takes precedence over the query cursor. The server replays committed events and
then streams live events. A reconnect uses the last processed sequence. Consumers
must discard already processed sequences. A snapshot's watermark is the initial
cursor. Malformed or future cursors return 400. A pruned cursor returns 410 and
requires a fresh snapshot. Retention is 30 days and is pruned on startup.

The default listener binds to `127.0.0.1`. Unauthenticated mode rejects public
bind addresses, public URLs, foreign Host and Origin headers, and proxy forwarding
headers. Loopback aliases are allowed with the actual listener port. There is no
OIDC login in this increment.

For authenticated access, create one token per sender:

```sh
bun run ovh token create example-agent
```

The command prints the bearer once. Store it in your credential manager. Only its
SHA-256 digest and sender are stored in SQLite. Set `auth.mode = "token"` and send
`Authorization: Bearer <token>`. Optional `auth.token_env` names an environment
variable that enrolls a bearer at startup. Effective configuration exposes the
variable name, never its value. Database files use mode 600.

A non-loopback listener requires token mode. A public origin must be an HTTPS
origin in `server.public_url`. The HTTPS proxy must preserve the configured public
Host and Origin. On a non-loopback bind, token mode still accepts only the bound
Host or the explicitly configured `public_url`. TLS termination is outside this increment. A public URL never
makes unauthenticated mode acceptable.

## Durability and generations

Forward migrations use `PRAGMA user_version`. A database from a newer runtime
fails closed. WAL and foreign keys are enabled. The core owns SQL and tables.
Only the platform implementation imports `bun:sqlite`.

Every state write and its event share one SQLite transaction. Sequence numbers
are assigned by SQLite and do not reset after retention deletes all events.
Listeners run only after the outer transaction commits. A disconnected consumer
cannot roll back committed state. Snapshot and watermark are read together.

Idempotency stores the first result in the same transaction. Keys are scoped by
sender, operation and working folder. A retry returns the saved result.
Reusing a key for another payload returns 409. This mechanism covers local state
mutations. Future external effects need their own provider correlation and
reconciliation. It does not make an arbitrary network call transactional.

Each attach increments its connection generation. Old client, provider and backend
generations fail `Store.accepts`. Playback has its own epoch. The voice relay uses
a transient last-connection-wins lease behind `ClientLease`. Durable recovery
implements that port separately.

External envelopes are validated and logged before the fake provider receives
them. They carry source, kind, ID, time and text. This is a label, not a permission
system. The fake live adapter preserves explicit user/assistant history roles.
The fake agent preserves task identity across retries and reports cancellation
as requested. No fake claims to have executed real work.

## Local verification

`bun run check` performs frozen installation, generation verification, formatting,
strict compilation, typed lint, dependency graph checks, unused-code checks,
neutrality, negative guardrail fixtures, isolated unit/property tests, real HTTP
and CLI smoke tests, per-file line/function/statement/branch coverage, builds,
browser graph inspection, production advisory/license checks and secret scans.

The schema is initially additive. Once a base OpenAPI document exists on
`origin/main`, `oasdiff` rejects breaking changes. A negative fixture already proves
that removing an endpoint fails. No remote CI result is implied by a local check.

Coverage floors follow the architecture: core state is 95% lines/functions/
statements and 90% branches, config/tools 90% and 85%, adapters/API 85% and 80%.
Generated validators and type-only contracts are excluded by named paths.
Istanbul records branch coverage while running entirely on Bun.
