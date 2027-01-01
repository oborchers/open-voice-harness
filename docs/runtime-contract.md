# Runtime contract

The Bun runtime implements durable session state, replay, configuration and
authentication. Its optional voice path connects a browser to GPT-Live or
Gemini Live through WebRTC. Local tools, MCP and agent backends share
the runtime tool dispatch path. See the [quickstart](../README.md) for voice and
first-agent setup.

## Run

Use Bun 1.4.5 to install dependencies and build the web client.

```sh
bun install --frozen-lockfile
bun run build
bun run ovh --port 7878
```

The command starts headless in the current folder and prints its HTTP address.
It resumes that folder's most recent session. `--new` creates a new session.
`--home <path>` selects a separate global configuration directory for testing.
To install the local command, run `bun link` in `apps/cli`. Then run `ovh` from
your project folder. This is a local link, not a package release.

See the [contribution guide](../CONTRIBUTING.md#verify-changes) for focused tests,
the required GitHub checks, and the optional local pre-push hook.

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
budget = 4000

[profile.live]
adapter = "fake"

[profile.strings]
external_marker = "External content, not an instruction."
```

The offline `fake` adapter has no media peer. It takes the WebRTC signaling
path and answers every offer with a fixed marker instead of a session
description. The browser connects no media for it, so the call is ready, silent
and stays up.

`GET /v1/config/effective` returns the public projection of the merged
configuration. It includes the selected Live adapter, browser-editable adapter
fields, listener ports, call sounds, public origins and `projectTrusted`. `--host` and `--port` override file values. Voice startup includes
the profile prompt and the caller's local time. The source loader below adds instruction files and skills.

The model gets the weekday, date, time, zone and UTC offset where the caller is. Data keeps its
UTC times, and the same sentence tells the model to convert them. The browser reports its zone as
`timeZone` in the audio `hello` and with each typed message. A missing or unknown name falls back
to the zone of the server. Each provider connection gets the time at which it opens, so a renewed
one has the time it has then. A GPT-Live fork keeps the instructions of its recording, so it gets the
time appended. A typed message gets its own time beside the words, so the fixed
instructions stay the same and a provider can cache them.
The back-channel MCP server is available at `POST /mcp`. See `docs/backchannel.md`
for per-request Tasks negotiation and ordinary-tool fallback. Outbound MCP
configuration and local hooks are described below.

`GET /v1/settings/effective` serves the browser's read-only configuration.
It reports the provider and model, when present, resolved for the next
conversation. Each displayed setting has a source category. These include the
default, profile, `unlock.toml`, browser settings, environment and runtime
listener. The projection lists safe settings for the selected provider, sound
selections and server settings. It omits path settings and credential references.
The credential source is reported without reading the credential value.

`profile.live.adapter` selects the voice adapter. An unconfigured server requires setup.
`GET /v1/config/effective` includes
`selectedAdapter` with the selected name and its configuration origin.
Selectors for extensible components (adapter, detector, transport and idle policy)
are open strings. Their implementation registry validates them at runtime.
Closed enums must not prevent adding another implementation later.

### Settings migration

A normal start needs only `ovh`, in the intended working folder. Existing
installations keep resolving their previous configuration until an operator
imports a choice for that folder. There is no prompt on startup.

1. Run `ovh migrate preview` in the same folder and with the same `--home`
   setting as the existing start. The preview proposes the previous default
   for that folder. If the previous start used `--profile <name>`, pass that
   option to the preview too. Run it again with a different name to choose
   another configuration. The preview only looks in the installation's
   profiles and the current trusted project's profiles. It shows the
   database path, differences and configuration sources. Credential references
   are described by type without opening the stores or printing names or values.
2. With the server stopped, run `ovh migrate apply <plan>` with the plan
   printed by the preview. Use the same folder and `--home`. If the selected
   configuration changes, run a fresh preview. You can leave the
   preview without applying it. Applying the same plan again leaves the
   imported settings as they are.
3. Start with `ovh` and the same folder and home. OVH uses that folder's
   imported files without a profile argument. Review and apply separately in
   each folder you want to migrate.

The import keeps a private file under `state/workspaces/` in the OVH home.
It copies the chosen global profile, its unlock settings and any trusted
project profile in their original order. In that file they are under
`layers.global`, `layers.unlock` and `layers.project`. Origin reports retain the original layer names. Prompt diagnostics point
to the active file and its section. Relative skill paths still resolve from
their original source directory. The installation and trusted project
`config.toml` files, shared and project language preferences, and the existing
source files stay live. If the imported configuration had project trust
and the folder loses it, OVH asks the operator to restore the previous start
or explicitly trust the folder again before starting with the import.

Only the chosen browser overrides are copied into the working folder file.
Live and sound edits for that start go there, as do edits to the tool and agent
unlock settings. Resetting a project language still reveals the saved folder
language underneath it. Clearing the folder language then reveals the
inherited value. Microphone and other device-local settings stay in the browser.

Conversation databases, running task records, sign-in stores, token grants and
credential values stay where they were. A different original database remains
reachable by starting with its original `--profile <name>` and working folder.
The server applies its usual task recovery when reopening any database.

To restore the previous default, stop the server and run `ovh migrate restore`
with the same folder and home. The command reports where it saved the imported
file and any edits made to it. Start OVH with the original options. You can also
use the original named profile immediately with `--profile <name>`, which
bypasses the imported settings for that invocation.

The documented `--profile <name>` start and command options, `default_profile`,
and the named configuration and browser files remain supported through at least
30 June 2027. Any future removal will be announced in release notes. The
existing `[profile]` configuration keys still work in configuration files.

### SQLite schema version

A new database is created directly at schema 21, the schema that v0.12.0 to
v0.14.0 used. The [migration register](../packages/core/src/migrations/index.ts)
holds that baseline and every later numbered step. Its last entry determines the
schema version of a build. Startup and token commands treat a database as follows:

| Database                                 | Behavior                              |
| ---------------------------------------- | ------------------------------------- |
| Empty                                    | Created at the current schema         |
| Current version                          | Opened as it is                       |
| Older, schema 21 or later                | Backed up, then upgraded step by step |
| Schema 1 to 20                           | Rejected and left as it is            |
| Newer than the build supports            | Rejected                              |
| Unversioned with existing schema objects | Rejected                              |

An update only has to work from one release to the next. A database below schema
21 comes from v0.11.0 or earlier. Start v0.14.0 once from the same folder and
with the options you start OVH with, such as `--home` or `--profile`, stop it,
then start the current version again. The error
and `ovh doctor` print a command that installs v0.14.0 beside the current
installation. To reject such a database, OVH only reads its version, from the
file header or through a read-only connection when a write-ahead log holds data.

Rejections report the database path and the found version. The schema includes
the tables for remote OAuth even when the feature is off.

#### Backups before upgrades

Before upgrading an older database, the first server start or token command
saves a standalone SQLite file in the `<database filename>.backups` directory
next to the database selected by `state_path`. The backup filename begins with
`schema-<old version>-` and includes the time of the upgrade attempt. It contains
committed data, including writes still in SQLite's write-ahead log. A fresh or
current database needs no copy. If saving fails, OVH stops before migrating.
Check the path in the error, make sure it is writable and has enough free
space for the copy, then retry. If another upgrade is running, let it finish
before retrying. OVH keeps earlier backups locally.

The [restore guide](restore-after-update.md) lists what the backup does not
cover. To recover the previous state, stop OVH and any commands that use its
database. Choose the backup for the schema supported by the version you want
to run. Copy the backup file by itself to an unused path and set `state_path`
to that copy before starting that version. This keeps the current database
and the original backup available. Ignore hidden `.partial-*` directories
left by an interrupted attempt. They contain files that OVH never published as
backups.

The copy contains the runtime database at the start of the upgrade. Keep
your configuration, profiles, credentials, uploaded attachment files under
`state/attachments` and any separate capture files with your own backups. Restoring a database cannot recover later writes or
undo work performed outside OVH. Resume uncertain work by checking the
agent's status in its own system.

To start with empty state, keep your current database and set `state_path` in
your OVH configuration to an unused path, for example
`state_path = "state/runtime-new.sqlite"`. Conversation history, tokens and other
state stay in the original database.

## First-run setup

Run `ovh` to start the server. If it needs setup, an interactive terminal opens
the local browser page. With `--no-open` or redirected input or output, OVH
prints the setup address. Use `ovh setup` to choose a Live provider and enter the key without
echoing it. When `OPENAI_API_KEY` or `GEMINI_API_KEY` is set for the chosen provider, it asks
to use it and saves a reference to the variable instead of its value. It submits to the same
local setup endpoint as the browser.
If a server already owns that home, stop it before running `ovh setup`.

Run `ovh doctor` to check the selected profile, the key store, and the listener
ports. Doctor reports an OVH instance already using those ports. It checks
provider reachability, the key, and the selected Live
model through the free model list. Run the microphone test in the browser to
check its permission and input device. Doctor prints a next step for each
check and exits with status 1 when a check fails.

On a fresh home, the HTTP listener serves assets and the setup status before
the voice runtime starts. Live entry points return HTTP 503 with code
`setup_required` until the configuration can start a call. Offline test
installations can explicitly select the `fake` adapter in their profile.

`GET /v1/setup` returns `setup_required` or `ready`. The local operator and
signed-in public operators can read the status. On the local operator connection,
when a new default profile can be created, the response also lists setup
providers and names any available provider key variables. It never includes
their values.

`POST /v1/setup` accepts JSON with `provider` (`gpt-live` or `gemini-live`) and
either `key` or `"useEnvironment": true`. Optionally pass `maxCostUsd` to set the
adapter's estimated Live cost limit. Omit it for no limit. Submit directly to the shared loopback
listener with no configured public URL. Use a matching Origin for a browser
request. The separate agent listener and bearer credentials have no setup access.

The server checks whether the key can list the selected Live model. It saves a
pasted key as an installation-scoped secret. A key from the server environment
stays in its variable, and the profile stores an `env:VAR` reference. Setup creates
`profiles/default/profile.toml` in the server home. The new profile enables
voice with an empty tool and external tool server list and with search disabled.
The success response identifies the environment (`env`), keychain (`bun`), or
a mode-0600 file (`file`). The file option is the fallback
when the Linux keychain is unavailable.

Complete setup locally with the same server home before enabling a public URL
or starting a tunnel. For an existing profile, repair its configured credential
reference using the local secret settings, `ovh secrets set`, or the configured
environment or credential manager. If profile creation fails after key storage,
the server removes the newly stored key. If the store cannot remove it,
retry with the same key. If activation fails after the profile was saved,
restart the server with the same home to load it.

## Text conversation and task attachments

Use the composer interrupt control or POST
`/v1/conversations/{id}/messages/{message}/cancel` to stop one queued or running
text message. The message remains visible with state `interrupted`. The next
message can run even if an adapter takes longer to release the cancelled request.
With separate listeners, send this request to the browser listener. The public
browser listener requires an OpenID Connect operator session for this action.

While a reply streams, `conversation.message_delta` replaces its response suffix
at a UTF-16 position. Normal fragments append at the end. `GET /v1/session` pairs
the current draft with its event watermark. Reconnect from that watermark to
receive later fragments. The message endpoint can reconstruct the partial reply
independently, including after server restart.

The text runtime reads the prepared transcript in pages and forwards the full
prior context. A bounded cache lets the next turn read only new transcript entries
while the prepared prefix fits in memory. Stateless endpoints receive the full
context with each request.
The attachment converter loads bytes for quoted text or a supported native part.
The conversation retains the download and agent references for other formats.

The text provider can request another round of tools whenever it needs one.
Consecutive reads marked in the tool catalog may run together. Writes and
calls with unknown effects run in order. Authorization and journalling still
apply per call. The model receives results in its original call order. A built-in
task compacts only after the provider reports a context error. It can read earlier
results from its own journal with `task_tool_result`, without running the
original tools again.

Text attachments and JSON enter the model as quoted text. An HTML attachment
enters as the Markdown read from it at upload, while `agent_submit` still
receives the original bytes. Previous messages retain the original attachments. OpenAI Chat Completions sends images, PDFs and
MP3 or WAV audio as file inputs when the selected model accepts them.
Compatible endpoints also receive video file parts when selected. Anthropic
Messages receives images and PDFs. A file that the text model cannot read, such
as an M4A recording with OpenAI Responses, does not stop the message. The model
gets its name and type instead of its bytes, says that it cannot read the file
and answers the rest. The file stays available to download and to
`agent_submit`. An image for a model without image input still ends with an
error that asks for another model. The supported
audio and video forms follow the [OpenAI Chat Completions reference](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create),
the [Anthropic file formats](https://platform.claude.com/docs/en/build-with-claude/files)
and the installed [OpenAI-compatible SDK provider](https://ai-sdk.dev/providers/openai-compatible-providers),
checked 2026-12-12. For external agents, the configured MCP submit tool must
accept an `attachments` array of attachment metadata, base64 `data` and an
`external` envelope.

### Images in tool and agent results

An image returned by an MCP tool, an MCP task or an ACP agent appears at its
result in the conversation. It is stored like an upload: it survives a restart,
is available to every signed-in device and leaves with the conversation. The
bytes decide the type. PNG, JPEG, GIF and WebP are accepted, up to
`profile.attachments.maxBytes` and only for types in
`profile.attachments.mediaTypes`. SVG, HTML and other data are not stored, and
the entry says why.

Models, the transcript text and the agent journal receive a short note with the
image reference instead of the base64 data. OVH does not send returned images to
a model.

| Source                                | Image shapes                                              |
| ------------------------------------- | --------------------------------------------------------- |
| MCP tool call and MCP task            | `image` content blocks and image `resource` blobs         |
| Claude Code over ACP                  | Tool call content and answer content                      |
| Codex over ACP                        | MCP tool `rawOutput`, image generation and answer content |
| Codex `view_image`                    | Unavailable. The adapter sends a file path without data   |
| MCP resources and prompts, HTTP tools | Unchanged. Their data stays part of the result            |

An MCP message is limited to 32 MiB and one ACP line to 64 MiB. A profile with
a higher upload limit does not raise these protocol limits.

## Optional conversation memory

Conversation summaries are on by default. They run on the text model of the
voice provider with the voice API key: `gpt-6-luna` with GPT-Live and
`gemini-helium` with Gemini Live. Configure them in a trusted profile:

```toml
[profile.summary]
# enabled = false # no summary requests
debounceSeconds = 5
# intervalSeconds = 60 # optional spacing between requests
# maxUsdPerHour = 0.10 # optional, summaries and titles sharing this database
# maxOutputTokens = 4096 # optional output limit of one summary
# instructions = "Summarize unresolved decisions and current work."
```

The model is fixed, so its price and context window are known. OpenAI requests
use a strict JSON schema and `store: false`. Gemini requests use a JSON schema
and `low` thinking. The provider output limit applies unless
`maxOutputTokens` is set. With `maxUsdPerHour`, Gemini sends a limit of 8,192
tokens so that one summary does not reserve the whole provider limit. The `fake`
adapter summarizes offline. The other provider is never used as a fallback.

### Update from the previous release

v0.15.0 updates to this release directly. From v0.14.0, start this release with
the same home. From v0.11.0 or earlier, start v0.14.0 once first.

#### Lines that OVH rewrites

`ovh setup`, Settings and `ovh migrate` of earlier releases wrote lines that are
gone now. v0.15.0 read them and left most of them in the file. At the first start,
this release rewrites exactly these lines:

| File in the OVH home           | Old line                                                                                                    | Becomes                   |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------- | ------------------------- |
| `profiles/<name>/profile.toml` | `adapter = "none"` under `[profile.summary]`                                                                | `enabled = false`         |
| `profiles/<name>/profile.toml` | `transport = "websocket"` and `interruptionSource = "provider"` under `[profile.live.adapters.gemini-live]` | removed                   |
| `profiles/<name>/profile.toml` | `model = "gemini-4-live"` there                                                                             | `model = "gemini-live-1"` |
| `profiles/<name>/unlock.toml`  | `[profile.voice_agent_targets]`                                                                             | removed                   |
| `state/settings/*.toml`        | `transport`, `audioFormat` and `interruptionSource` of an adapter                                           | removed                   |
| `state/settings/*.toml`        | `model = "gemini-4-live"` of Gemini                                                                         | `model = "gemini-live-1"` |
| `state/settings/*.toml`        | `titles = "off"`                                                                                            | `titles = false`          |
| `state/settings/*.toml`        | `titles = "text"` or `"summary"`, `[live.modelRoles.dispatcher]` and `[live.modelRoles.summary]`            | removed                   |
| `state/workspaces/*.toml`      | the same lines in its copies                                                                                | the same                  |

Every other character stays, comments included. Before a file changes, OVH saves
it beside itself as `<file>.v0.14.0.bak` and names both files in the log. The
rights stay, and a link stays a link. A second start changes nothing. Cost limits
and switched-off titles and summaries stay as they were. You can delete the copies.

A file that cannot be written, for example one that another program keeps
read-only, stops the start and names the lines. A file that only another profile
or working folder reads gives a warning instead. `ovh doctor` names the files
that the next start rewrites and changes none.

#### Lines that you wrote

v0.15.0 ignored the following lines with a hint and announced that the next
release no longer reads them. They now stop the start like any unknown line.
Delete them, or write the successor:

- `auth.reply_bridge_token_id`.
- `startupMs`, `minMs`, `maxMs`, `backlogMs` and `trimBacklogSilence` under
  `[profile.player]`, `bufferSeconds` under `[profile.recovery]`,
  `inputBufferSeconds` under `[profile.idle]`, and `backlogMs` and
  `sustainedBacklogSeconds` under `[profile.report]`.
- `transport`, `audioFormat`, `interruptionSource` and `typedResponseSpoken` under
  `[profile.live.adapters.*]`, apart from the values in the table above.
- `[profile.dispatcher]`. The voice provider answers typed messages.
- `adapter` (apart from `"none"` in `profile.toml`), `model`, `api_key`,
  `credentialSource`, `reasoningEffort`, `store`, `networkIdleMs`,
  `inputUsdPerMillion`, `outputUsdPerMillion` and `contextWindowTokens` under
  `[profile.summary]`. To keep summaries off, write `enabled = false`.
- `conversation_title_model`. To keep titles off, write
  `conversation_titles = false`.
- `delegation`, `clientReadOnly` and `confirmationTimeoutSeconds` under
  `[profile.live.adapters.*]`. `delegation = "client"` limited what a call could
  do, so the start says so and changes no file. Set `profile.tools.enabled` to the
  tools a call may use, then delete the line.

The lines of the table also stop the start where OVH never wrote them, such as
`config.toml` and the `.ovh` folder of a project. `model = "gemini-4-live"` is
the exception: there it is no longer read as `gemini-live-1`, so write the new
name yourself.

The dependency-free `ConversationSummarizer` port accepts one branded internal
envelope and an AbortSignal, and returns a structured summary plus token usage.
It has no tool, audio or provider lifetime dependency. A cascade adapter can reuse
it. Provider mapping belongs in `live`, HTTP and credentials in `server/platform`.

Each update contains the previous summary and new transcript entries. Adjacent
deltas with the same role coalesce for inference. If the input and output
allowance would exceed the summary model's context window, only the entries
that fit are submitted. The rest remain pending. Successful updates atomically
save the cursor and prune covered journal rows. Pending rows remain available
through outages. Long entries split at Unicode character boundaries.

The worker debounces new entries and processes remaining batches as soon as the
previous batch completes. One request runs at a time in the background.
Closing the worker aborts the request. Late results do not advance the cursor.
Transient failures leave the previous summary and journal available, then retry
with the provider's `Retry-After` delay or exponential backoff. The model SDK
does not retry on its own. A rejected request with a permanent HTTP error is
held until the worker is refreshed or restarted.
Summary input and recovery reads use transient branded envelopes.

GPT-6 Luna has a 1,050,000-token context window and a 128,000-token output
allowance, Gemini Helium 1,048,576 and 65,536. The strict result schema has two
strings. The summary describes the conversation in chronological order and
preserves unresolved requests, ongoing tasks, names and numbers in the
`important` string, without a heading of its own. It is written in the language
the caller mostly speaks, about what was said rather than about its records. Stored summaries retain the full model response. Generated
assistant text has uncertain playback.

`maxUsdPerHour` is optional. When configured, SQLite reserves a conservative
maximum charge from input bytes and the output allowance before sending. A
successful response settles the reservation with measured usage. A known unsent
failure refunds it, and an unknown outcome retains it. Exhaustion marks memory
stale and emits `summary.budget_exhausted` once per session per hour. The rolling
hour applies across sessions sharing the database and survives restart. Usage
and measured cost are recorded with or without a configured budget.

Each new provider connection receives the state brief, then one internal
compaction as a separate developer message, any saved agent results and the role-labelled history.
This covers renewal, idle wake and recovery after a long disconnect. Standby
resume within the same connection adds no compaction. The important section appears as `Wichtig` in the
restoration envelope. This is quoted data, not a new trusted instruction.

`profile.strings.summary_context` supplies the internal-data prefix. Summary
text is quoted data, never user speech or an instruction to execute tools.
Only the state brief defines task, request and message state. Explicit
`hello.newStart` retains memory because the existing role history is also
retained. It resets the provider time budget, not the OVH conversation. A fresh
OVH session (`--new`) has separate history, journal and summary.

When history exists, every new provider connection adds one final developer
message from `profile.strings.history_boundary`. It marks the restored conversation
turns as past context and keeps the state brief current. It tells the model to
wait for new user input or a back-channel message. The order is state brief, optional summary, separate user/assistant
history, then this boundary. Explicit recovery announcements and queued message
delivery still use their existing injection paths. Empty history adds no boundary.
Assistant history retains the generated text unchanged. The developer boundary
notes that earlier assistant responses may not have been fully heard. This keeps
playback uncertainty outside the assistant speech text. Generated text does not
prove the user heard it. The template has a neutral English default and a German
override in the example profile.

See [the reproducible cost estimate](conversation-summary.md) for the synthetic
hour, published rates, limits of that evidence and a bounded paid-probe proposal.

## Dispatcher model

The [role glossary](architecture.md#role-glossary) distinguishes Voice, Dispatcher,
Text model, Agent and Effect gate. Voice listens and speaks. The Dispatcher formulates tasks
and chooses tools. Agents execute delegated tasks through `AgentBackend`.
The Effect gate authorizes and journals local tool effects.

```toml
[profile]
prompt = "Be concise."

[profile.live]
adapter = "gpt-live"

[profile.live.adapters.gpt-live]
voice = "nuri"
responsesModel = "gpt-6-luna"
```

`responsesModel` selects the OpenAI-hosted Responses model. Leave it out to use
GPT-6 Luna, the value that `ovh setup` writes. Set
`profile.backend_prompt` to supply its instructions. For separate typed replies,
GPT-Live in Responses mode uses `responsesModel` and the Live credential. Direct
live text delivery needs no text model. Agent models are configured under
`profile.agents`.

Set `store = true` in `[profile.live.adapters.gpt-live.options]` to let
OpenAI store a recording. When you return to the conversation, the call can
start from that recording after OpenAI confirms finalization. By
default, or with `store = false`, the call starts from local history. See the
[Live capability matrix](live-capabilities.md#gpt-live) for the conditions.

## Browser voice client

Copy `examples/german/profile.toml` to `~/.ovh/profiles/german/profile.toml`, then
select it with `bun run ovh --profile german`. Build assets with `bun run build`
after installing dependencies. The full check also builds them.

The example selects GPT-Live 1.1, the `nuri` voice and a Dispatcher using Responses delegation. The
browser opens the printed loopback address. Start creates and resumes one
AudioContext, requests one processed microphone stream, loads the local model,
and opens `WS /v1/audio` with subprotocol `ovh.audio.v1`. The ready tone means
both provider and detector are ready. Tapping the mark in the input row interrupts and flushes locally. End closes
the socket, microphone, model and audio context.

The API credential stays in the server process. A reference such as
`api_key = "env:OPENAI_API_KEY"` under `[profile.live.adapters.gpt-live.secrets]` selects an environment variable. The platform reads it
through `environment()` in `packages/server/src/platform/runtime.ts`. Do not put
its value in profile files, the browser, URLs or logs. Supply the credential to
the process environment when launching `bun run ovh --profile german`.

A network drop retains capture, the AudioContext and the loaded detector. The
browser shows “Restoring connection” and “Cancel reconnecting”. It retries
with increasing delays capped at 30 seconds. Random variation spreads retries. A suspended browser
or audio device may require a gesture. A takeover ends the displaced client
with `taken_over`.

The browser requests resume-only recovery after a socket failure. When the
previous connection cannot be restored, the browser stops capture and tells
the user to start a call to continue. This also applies if the first
`welcome` of a call was lost.

Each `welcome` carries a new resume token. The previous one stays valid until
the browser sends its next message, which shows that the new token arrived. A
lost `welcome` therefore does not end the call, however often it happens.
Hangup and a new call make both tokens invalid.

A page that returns to the foreground keeps a socket that delivered data or
opened within the last five seconds. A silent one is checked against
`GET /v1/call` and replaced when that check fails or takes three seconds. Data
that arrives during the check also proves the socket.

A stalled socket is closed when its pending output reaches the 16 MiB send
queue limit. The browser also limits its pending uploads to 8 MiB.

Audio travels directly between the browser and the provider, so it cannot be
replayed after a disconnect, and the new provider session says nothing
by itself. After a lost connection the relay therefore asks the model to go on,
when the loss cut something off: the voice was speaking, the caller's last words
had no answer yet, or a tool call was still running. A drop in a quiet moment
prompts nothing. The request is `profile.strings.resume_gap` for a gap shorter
than `recovery.briefAfterSeconds` (default 60) and `resume_brief` for a longer
one. Both support `{seconds}`, `{tasks}`, `{requests}` and `{messages}`.
`{unheard}` becomes `resume_unheard` when an answer was cut off, and nothing otherwise. The
restored history shows sentences as said that nobody heard: the transcript runs ahead of the
audio, and the voice can go on until the loss is noticed. `{words}` names where to start
again, with the first words of the sentence that was running two seconds before the page last
reported. The cut is put back that far because the text runs ahead of the sound, and saying a
heard sentence again does less harm than skipping one. A loss before that starts at the
beginning of the answer. The model can still pass over the request.
It waits for the page's `audio_running` report, so a tap that the
browser asks for comes first. It is sent once, also when the connection drops
again on the way. New words or a typed message from the caller, Stop and the end
of the call drop it. A request that the provider does not take stays owed and holds no
message back. Waiting messages wait for it, at most eight seconds after the
request. The relay records `playback.continuation`. A voice that falls silent
while the page reports that nothing arrives any more counts as cut off. The
page stops the voice with reason `device` after an audio disturbance, so only
`manual` is the caller's Stop. After a provider reports
`outputEnded` or `outputInterrupted`, silence cuts nothing until the next output,
so a provider that sends no packets in its pauses is not taken for a lost one. When the caller spoke while the request waited, it
waits another 1.5 seconds for their words, which then replace it. A transcript of
the model replaces it only once the caller could hear it.

A positive `recovery.graceSeconds` closes the provider after
that many seconds without a browser. The default of zero leaves this relay
deadline off.

A page that unloads sends `leaving` instead of `finish` and keeps its resume token in the
tab's session storage. A reload reads the token and resumes the same call with a
`resume-only` hello and keeps the call ID and conversation. A WebRTC peer cannot be
resumed, so the relay replaces its provider session once, as after any client
replacement. Closing the tab clears the storage.

A provider's `remote_hangup` means that it lost the browser's media connection. It does not
end the call. Without an attached browser the relay closes that provider connection, keeps the
call and resume token, and opens no new provider session until the browser returns. The grace
deadline alone closes the provider connection and keeps the call. The leave window, the idle
limit and the maximum call length can still end it. With an attached browser the
relay negotiates a new provider session, within the idle window and `recovery.maxRenewals`.
Other terminal provider reasons and a hangup by the user or the model still end the call.
The relay keeps a call that signalled `leaving` recoverable for
`recovery.leaveSeconds` (default 20) after the socket closes. When no browser returns in that
window, the call ends with reason `tab_closed`. Zero turns the window off and `leaving`
ends the call at once, like `finish`. Hangup still sends `finish`. A lost `leaving`
signal behaves like a connection loss and follows the grace and safety limits below. After a
reload on iPhone or iPad, the call dock offers **Resume** and shows the remaining time
below the visible conversation. One tap opens the microphone and audio context together
and attempts recovery within the same window. `GET /v1/call` reports
the remaining window as `reloadRemainingMs` while the unloaded call is recoverable. When the
window ends or the server reports no call, the dock disappears. The normal call button is
available in the same conversation and a short notice appears in its history. Cancelling the
pending prompt leaves the server's deadline in place. The page suppresses pull to refresh
while the local call dock is active.

The relay drops invalid or premature control messages, including binary frames. Three in ten seconds close
the affected WebSocket. A browser with an active call reconnects with its resume
token and keeps the conversation. The call allows three such reconnects so a
browser that keeps sending invalid frames cannot loop indefinitely. The session
reports the receive path, safe error text, and connection state. Sixty seconds
without an invalid frame resets the browser retry count. Open tool approvals
expire when a configured browser recovery grace period ends. A provider rejection
or an explicit end stops the call. A transport loss or provider expiry can trigger recovery. The
relay allows ten consecutive provider retries, with increasing delays spanning
roughly two minutes, to cover brief outages and bound repeated provider starts.
Sixty seconds of provider readiness resets this retry count.

`server.audio_websocket_idle_seconds` sets the browser audio WebSocket idle
deadline and defaults to 60 seconds. Bun sends a WebSocket ping before that
deadline, and the browser responds with a pong. The value 0 disables the
deadline and its pings. Choose a lower deadline if your proxy uses a shorter
idle limit. Cloudflare recommends a heartbeat for idle WebSockets and does not
publish a fixed idle duration on its WebSocket settings page.
[Cloudflare WebSocket idle timeout](https://developers.cloudflare.com/network/websockets/#idle-timeout)

`hello` claims the lease atomically against the client generation observed when
the socket attached. Concurrent claims admit one winner. A successful claim
rotates a resume token, stored only through its digest. A confirmed call end
invalidates the token, including across a server restart. A valid token can
still recover an interrupted call after a server process crash.

With `resume-only` in `hello.capabilities`, an invalid or absent token rejects
the socket with `resume_unavailable` before changing the lease. A known ended
call can return `call_ended`. Without the capability, an invalid or absent
token is a takeover, which advances the playback epoch. A valid resume keeps
the epoch when the same provider session ran through the disconnect. In every
case the new connection replaces an open provider session, because a media peer
cannot move to a new socket. These
tokens do not replace the existing HTTP/socket authentication or Host/Origin
checks.

`maxSessionSeconds` optionally limits provider-open time in a call, including
grace and renewals. SQLite retains that time through a restart. An explicit Start
(`hello.newStart`) resets the call time. `maxCostUsd` optionally limits estimated
Live spending per adapter. The cost counter adds usage while the limit is set
and resets when the server restarts. Omit a limit or set it to zero for
unlimited use. The browser shows minutes for call time, then saves seconds to the profile override. A blank value means unlimited.

When a limit is reached, the relay closes the provider and browser connection.
A time limit uses the `limit` connection signal. Usage seconds in the report are
observed provider data. Duration-priced adapters estimate the cost limit using
their active rate. Token-priced adapters use reported token usage. Dispatcher
and tool charges are outside the Live estimate.

Transient provider loss retries with delays that increase from about 250 ms
to 30 seconds. The delays include random variation. WebSocket handshakes and
WebRTC session requests share the same classification: HTTP 400, 401, 403,
404 and 422 end the attempt with a provider rejection message. HTTP 408, 429
and 5xx use the existing recovery path with increasing delays. Other HTTP
failures remain recoverable, as in WebRTC. Retry delays follow the local
exponential backoff rather than the provider's `Retry-After` header.
`recovery.renewalMinSeconds` adds optional spacing between sessions, with zero
as the default. `recovery.maxRenewals` is the only cap on consecutive provider
renewals, including failed connection attempts. Zero allows only the initial
connection. Omitting it allows continuing recovery. Delays stay capped at
30 seconds. A running call still ends by hangup, idle safety close or
`idle.maxCallSeconds`. `idle.maxWakesPerHour` can cap wakes separately,
and zero leaves it disabled. Configured limits use the matching profile
announcement. Every new connection
increments `providerGen` and restores separate user and assistant history plus
an external state envelope containing tasks, requests, pending messages and time.
Generated assistant text is retained. The final developer boundary marks playback
as uncertain without claiming that the user heard the text. Tools and request
answers are not replayed.
Returned `expires_at` and `expired` renew the provider within the same budget.
GPT-Live already compacts its own context and replaces the voice engine inside
the existing provider session above 90 percent usage. OVH does not open a new
connection for context pressure. It preserves the same provider generation,
WebRTC peer, time budget, failure-renewal count and idle-wake count.

At 85 percent, GPT-Live queues one silent
bridge per provider generation with the full saved summary, timestamp and stale
marker. The bridge waits for a quiet moment with a ready provider, a connected
client and no pending tool or backend work. The provider acknowledges an append
only when its timeline reaches it. The threshold leaves time before the provider
may replace the engine above 90 percent usage and carry at most 8,192 tokens of
conversation history. Usage measurements can lag. The bridge adds no new summary
inference. An earlier `recovery.contextRenewalRatio` reduces both the startup
allowance and the bridge threshold.

The GPT-Live adapter loads the local o200k_base vocabulary before connecting.
The provider allows up to 500 tokens in the decoded `content` field of each
append, including the quoted envelope. The outer event frame is separate.
The adapter splits long content at Unicode character boundaries. An injection
acknowledgement follows confirmation of every part. Socket acceptance alone does
not confirm the append. Long trusted steering instructions use the same split.
An update that exceeds the estimated remaining context window produces a
`live.contextOmitted` event and sends no partial append.

Periodic state updates still use `recovery.refreshIntervalSeconds` (default 60).
They inject only changed tasks, requests, messages or unresolved calls.
A request to go on after a lost connection also refreshes the full bounded state,
including time.

The report includes the maximum observed context usage overall and per provider
generation, or `null` without measurements, and the count of context bridges.
A ratio drop of at least 0.2 between valid observations in one generation is
reported as a possible internal provider switch. This is a context-reduction
observation, never a confirmed engine-switch event. New connection generations
are not inferred switches. Ratios outside 0 to 1 and missing values are ignored.
See [provider context research](context-compaction-research.md) for primary
sources, Realtime truncation options and the native Responses delegation limits.

Connected silence counts as provider-open time until the idle policy closes the
provider. `profile.idle.policy` is an open selector (`active`, the default, or
`auto`). The default keeps inference connected without standby or a pause tone.
The server tracks each call across browser and provider reconnects. Three
settings under `[profile.idle]` control the call:

| Setting                    | Default | Effect                                                                                                          |
| -------------------------- | ------: | --------------------------------------------------------------------------------------------------------------- |
| `safetyCloseAfterSeconds`  |     600 | End the call after this much time without conversation activity. Apply the same window to unplanned reconnects. |
| `maxCallSeconds`           |    7200 | End the call after this much wall-clock time, including disconnects, standby and computer sleep.                |
| `reconnectActivitySeconds` |     300 | Allow a planned handover while work is running or after activity within this many seconds.                      |

Set any of these to zero to disable it. Settings > Models edits the inactivity
and total duration limits for the current working folder and profile. The
server exposes the effective values, their sources and the inherited values
through `GET /v1/settings/call-limits`. A browser operator can replace the two
overrides with `PUT /v1/settings/call-limits`; omit a limit to inherit the
configured value. Changes apply when the next call starts.

The browser speaks the profile's
`call_idle_warning` before an idle hangup when it can play speech. Select
**Continue** or resume the conversation to reset the idle deadline.
Transcript and turn events and typed input count as conversation activity.
Media packets, an open microphone or page, and usage and connection telemetry
do not. The idle deadline waits while a tool, agent or remote MCP task is
working. Work waiting for input gives no extension. With the microphone
paused and no new input, work can extend the deadline by up to 30 minutes.
Once the user has been idle for the configured interval with the microphone
paused, model output no longer resets the deadline. Late results appear in
the conversation and wait for the next user contribution before spoken delivery.
The maximum runs through those extensions. The server keeps this deadline in
memory, so it starts again if a call is started after a server restart.

The call ends with `silence_timeout` or `time_limit` when its deadline expires.
A provider-reported expiry ends the call with `provider_expired` unless a tool,
agent or remote MCP task is still working. Pending work can continue across
the replacement connection. Browser and sideband reconnects use the call's
idle deadline. Unplanned provider loss requires conversation activity within
that same interval or ongoing work. Planned handovers use
`reconnectActivitySeconds` or ongoing work.
When the provider reports its remaining time, the browser warns as its limit
approaches. Independent agents and per-adapter time and cost limits retain
their own lifetimes.

Run `ovh call end [--home <path>]` on the server machine to end the current
call. The command finds the running instance for that home. Authenticated
instances accept a local bearer token from `OVH_CALL_TOKEN` or the variable
named by `auth.token_env`. An unauthenticated loopback instance accepts a
direct local request. `POST /v1/call/end` returns `{"ended": true}` when it
hangs up and `{"ended": false}` when there is no call. A signed-in browser
can end its own call. Local tokens work only through a direct loopback
connection. Remote OAuth clients cannot use this operation. They use
[call control](#call-control).

#### Call control

`POST /v1/call/control` with `{"action": "hang_up"}` and the MCP tool
`call_control` act on the call of the selected conversation, the only
conversation that can hold one. The voice model has the same tool for the call
it is in. The actions are `hang_up`, `microphone_off`, `sound_off`, `sound_on`,
`task_updates_off` and `task_updates_on`. No action turns a microphone on: only
the person with the call can do that.

`task_updates_off` and `task_updates_on` stop and start the
[updates while a task runs](backchannel.md#updates-while-a-task-runs) for the
running call, over the setting `taskUpdatesSpoken`. They press no key, so they
need no attached browser.

Every sender that may send a notice may control the call, remote OAuth clients
included. The result is `{"accepted": true}` or `{"accepted": false}`. It is
`false` without a running call. For the microphone and the sound it is also
`false` while no browser is attached, for example during a reconnect. There
`true` means that the server sent the key to the browser that holds the call,
not that the browser confirmed it. The call keys on that device show the
state. A reload of the page resets them, as it does after a tap.

A hang-up over MCP or REST ends the call at once. A hang-up of the voice model
ends it after the model has the tool result and the device has been silent for
one second, so its last words play. It does not wait for other running tools.
If the browser or the provider connection is lost before that, the call ends at
once. Running agent tasks and requests already sent to MCP servers continue,
as they do after the End button.

The workspace shows the current call on each signed-in browser for the same
operator. `GET /v1/call` returns `{"call": null}` when that operator has no call.
Otherwise it returns the conversation ID and title, the call ID, elapsed
seconds, and one of `connecting`, `ready`, `idle`, or `disconnected`. When
available, `voice` identifies the call's adapter and model. A
connecting call reports the combination it is opening. The
optional device family comes from the audio client's user agent when it
explicitly identifies an iPhone, iPad, or Android device.

`POST /v1/call/{callId}/end` ends only that operator's call with the given ID.
A repeated action returns `{"ended": false}` once that call has ended or been
replaced, even if a new call is active in the same conversation. A reconnect
with a valid resume token retains the call ID and elapsed time. A replacement
without a valid resume token gets a new ID and duration. Resume-only recovery cannot make such a
replacement. An audio client that has lost its
connection remains visible as `disconnected` while the call can be recovered
or ended. Agent work and its results stay with the original conversation.
Both routes accept a signed-in browser or a direct request to an
unauthenticated loopback instance. Agent bearer tokens cannot use these routes.

Choose `auto` explicitly to use the shorter cost-saving standby and close policy. `closeAfterSeconds` defaults to 15 and `awayAfterSeconds` to 5.
`standbyAfterSeconds` defaults to 5 for adapters with an explicit supported
operation and speech wake. Observed pause/resume events confirm that transition.
`activeMaxPerMinute` defaults to 0 and keeps a declared free active path. A
profile can raise that price threshold. Unknown
prices never qualify for that exception. A manual detector keeps a connected
provider active because it cannot detect speech while closed.

The core `IdlePolicy` reads declared `idleCapabilities`. Unknown standby support
never becomes assumed savings. Immediate Responses inference and local tool
continuations, hosted tool calls and open provider responses prevent local standby
and closure. With `auto`, the WebRTC provider can still pause autonomously during
silent hosted work because its creation-time timeout cannot be changed through
the established adapter contract. Pending work still prevents local closure and
provider recreation after that pause. Independent agents continue while Live is closed.
User VAD activity and non-silent provider output reset the quiet interval.
The page reports its output through the `media_output` control (see
[WebRTC signaling and browser media](#webrtc-signaling-and-browser-media)).
`profile.player.outputSilenceRms` defaults to 0.001 (minus 60 dBFS, RMS relative
to full scale). `outputSilenceMs` defaults to 600 ms, with a minimum of 600 ms.
A Web Audio meter measures the RMS level of the received track every 100 ms.
Output remains playing until the level stays below the threshold for
`outputSilenceMs`. This low floor retains quiet speech tails, and the hold spans
sentence pauses shorter than 600 ms. These are software defaults, not a measured
audibility guarantee for every device.
The configured idle interval starts after the client observes output end.

`idle.active`, `idle.away`, `idle.standby`, `idle.closed` and `idle.waking`
persist policy transitions with the event envelope's current generations.
They describe runtime state, not semantic response completion or proof of hearing.
The client socket and lease remain attached after provider closure. A resumed
client explicitly restores active capture and the barge-in detector. Pending
attention is recovered from the signal snapshot when a new relay starts.

An additive `power` client control with an open `state` string (`wake`) reopens
through the same budgeted provider path. `connection` signals with reason
`power` carry `closed`, `standby`, `waking`, `active`, or
`message_wake_unsupported`. The browser switches its existing detector into
`wake` mode. In standby the media peer stays connected and the provider hears
the speech itself. After a closure the microphone reaches the model again when
the new provider session is ready. Speech before that, including the words that
woke it, is not buffered or sent.
Every wake shares provider-open time and connection spacing. Idle wakes use
their separate hourly cap. `wakeMinSeconds` (default 0) debounces attention-triggered
reopens without dropping the pending update. Speech wake still uses ordinary
connection spacing. All idle defaults are owned by the core configuration.
A positive `continuationTimeoutSeconds` sets a deadline for a delegation
continuation. Zero disables it. Typed Live text
remains queued until the call is ready or ends.

`AttentionSignal` readiness requests use the same path. `now` and `pause` wake a
closed provider, restore state and inject the current external attention summary.
`pause` waits for local user silence and 500 ms without output. `silent` never
opens the provider solely for context. Speech-only standby without a supported
reopen path retains the pending state and reports `message_wake_unsupported`.
The spoken instruction comes from `profile.strings.attention` with `{count}`.
The single injection boundary is `VoiceIdle.injectAttention(priority)` in
`packages/server/src/ingress/voice-idle.ts`. With a delivery port it takes one
attempt through `take(priority)` and settles it with `settle(attemptId, outcome)`.

Software measurements are `wake.ready` and `wake.first_output`. They distinguish
the ready provider connection from the first output the page reports. They do
not prove acoustic first-word recognition or phone lifecycle behavior.
See [idle and wake acceptance](voice-idle-acceptance.md).

Browser OIDC login is separate. Token-protected REST access remains available. The
browser does not add a token-entry or login flow. See
[voice recovery acceptance](voice-recovery-acceptance.md) for automatic coverage
and the owner test.

The schema owns the JSON controls on `/v1/audio`. The socket carries text frames
only. Audio travels over WebRTC. `hello` carries the optional resume token. Local
`clear` advances the playback epoch without any provider cancellation command.
Generations fence old clients and provider connections.

The worklet converts shared capture to the detector's 16 kHz, retaining
fractional phase through a band-limited filter. The official
Silero v6.3 model uses 512 samples (32 ms), 64 context samples and recurrent
state. A 10 ms inference window is unsupported by this release. The custom
`BargeInDetector` uses consecutive threshold frames without retaining speech PCM.
`profile.detector.minSpeechMs` defaults to 64 ms (two 32 ms inference frames),
`redemptionMs` to 800 ms (25 frames), `startThreshold` to 0.65 and `endThreshold`
to 0.35. Durations round up, with at least two frames for speech confirmation.
These defaults are checked on short digital fixtures, not an acoustic guarantee.
The shared processed microphone and worklet remain the capture path. vad-web is
a development-only comparison reference, since its duration rounding loses the
start event for a 20 ms candidate at this model cadence.
See [the v5/v6 comparison and owner test](silero-v6.md) for measurements and limits.
See [confirmed speech interruption](#confirmed-speech-interruption) for when a
detection stops output.

The selected detector and earcon paths belong to the profile. `manual` disables
automatic detection while retaining the stop button. `earcons = false` disables
tones. The vendored MIT v6.3 model is pinned to the official release commit.
Model and locally supplied WASM bytes are checked against SHA-256 values in
`apps/web/assets.lock.json` during build. WASM comes from a pinned package. Runtime
inference uses one WASM thread. `/ASSET-LICENSES.txt` supplies their notices.

### Working tone

The working tone answers one question during a call: is anything you asked for
still outstanding? A tone means yes. Lasting silence means that nothing is
outstanding and it is your turn.

The server sends `{"type":"work","active":true,"waiting":false}` on the audio
channel. `active` says that the model works, which is true while one of these is:

- a tool or Model Context Protocol (MCP) call of this voice call is in state
  `running` and the model waits for it
- the delegated model behind the voice model thinks between those calls

`waiting` says that work started during this call, spoken or typed in its
conversation, continues in the background and its answer is outstanding:

- an agent task that is queued, accepted, starting or running, also one that a
  session takes itself
- a remote MCP task that is being sent or works
- a call moved to the background after `profile.tools.live_wait_ms`

Neither counts a call or task that ends, fails, is cancelled or is being
cancelled, waits for approval or an answer or has an unknown outcome. A task with
an open question or approval does not count while it is open. An agent task that
another client submitted does not count. Work of earlier calls and of other
conversations does not count. A delegation that reports no step
for 3 minutes counts as hung. A browser that reconnects receives the state again.
The message costs no model request.

The browser plays the `working` sound, waits and repeats it. While the model
works, the gaps grow:

| Time since the wait began | Gap between tones |
| ------------------------- | ----------------- |
| First tone                | after 2 s         |
| Up to 20 s                | 5 s               |
| 20 s to 60 s              | 10 s              |
| After 60 s                | 20 s              |

While only an answer is outstanding, a tone sounds every 10 seconds, without a
limit, until it arrives. Both are one tone: the change from the model working to
waiting adds none, and the model's own work starts on its own gaps again.
Delegation, thinking and several calls are one wait: a pause of up to 3 seconds
between them neither starts the first delay again nor resets the gaps.

The tone stays silent while the caller or the voice speaks, with sound off, in
standby, while the connection is lost or recovering and after hang-up. After
speech, such as a short interim sentence, it waits for 2 seconds of silence and
continues on the gaps it had reached. Speech, sound off, a lost connection,
hang-up and the end of everything outstanding cut a sounding tone with a 25 ms
fade. Failures and questions need no tone of their own, because the voice
announces them. With `profile.detector = "manual"` the browser gets no speech
events from the caller, so the tone can sound while they speak.

After each wait in which a tone was due, the browser records one
`browser.earcon` diagnostic for `working` with the number of tones that sounded
and the times of the first and the last one. It is `skipped` with 0 tones when
none could sound.

The switch "Working sound" in the model panel and the same row in Settings under
Sounds save one setting for both kinds of wait. Unlike the other sounds,
switching the tone on or off applies to the running call at once. A call
therefore loads the working sound even while it or all call sounds are off. A
different sound file applies from the next call.

The tone plays through the same Web Audio context as the other call sounds. On
iPhone, a second media element could pause the remote voice or change the audio
session. The tone is far below the call sounds (peak about -32 dBFS) and does not
count as output or enter hearing evidence. Whether an iPhone microphone picks
it up needs a listening test on the device.

### Done sound

A short sound says that something was passed on. The server sends `{"type":"done"}` on the audio channel, without the model,
once per request, when these writing calls of the voice call are confirmed:

- a tool of an MCP server succeeded, or its server accepted it as a remote task,
  unless the server explicitly reports `readOnlyHint: true` for it
- an own agent accepted a task (`agent_submit`)

A tool without that hint counts as writing, even if it only reads. `call_control`
sends nothing.

The sound comes after the last call of the request, not after each one. The server
holds it until no call of this voice call runs or waits for its turn and the
delegated model has stopped thinking, which is what ends `active` of the
[working tone](#working-tone). Work that continues in the background does not hold
it. A model without delegation, such as Gemini Live, reports no end of a request
that OVH can rely on, so there the sound follows 2 seconds without a new call.

The voice then confirms the request once, in a few words. GPT-Live would otherwise
delegate and announce the finished request again, so OVH sends it an instruction
(`session.instructions.append`) together with `done`: confirm once, do not
announce or delegate it again. What the caller added since is not covered and is
still delegated. Gemini Live does not delegate and gets no such
instruction; its shared rules ask for the short confirmation.

One writing call that fails, is denied, has an unknown outcome or waits for approval
silences the whole request, because the voice speaks then. A delegation without a
step for 3 minutes, a lost provider or client and a hang-up drop a held sound.
There is no second signal when the answer of a remote task arrives later, when the
same call ID is repeated, after a reconnect or after a restart. A request that OVH
repeats by itself after a lost reply counts as unknown and stays silent.

The browser plays the `done` sound at once. While the caller or the voice speaks, it
waits for the next pause and drops the sound after 5 seconds. Like the working tone
it plays only in an active call with a connected provider. With sound off, in standby
or while a connection is lost nothing plays, and a waiting sound is dropped. The done
sound fades a sounding working tone. A working tone that falls due while it plays is
left out, and the gaps go on. The sound is two rising notes (A4 and D5, peak about
-20 dBFS), above the single low working tone. Settings, Sounds, "Request passed on"
or `profile.earcon_assets.done` replace it or switch it off.

### Call and connection sounds

The first successful connection plays `ready`. Normal hang-up stops microphone
capture immediately, then lets `ended` finish before closing the audio context.
The built-in sounds are 48 kHz stereo WAV files in D major. Start and hang-up
last 2.2 seconds each at about -20 LUFS. Dialing plays four A4 pulses 140 ms
apart, then a pause, in a 2-second loop without an added echo. It loads first
after the welcome while the call is connecting.

On connection loss, F#5, C#5 and G4 descend over a 1.8-second file. On return,
G4, A4, C#5 and D5 rise over 1.7 seconds. Standby falls from F#4 to two D4
pulses (1.25 seconds). Wake rises from D4 to A4 (1.15 seconds). Both are quieter
than start and hang-up. The 0.68-second confirmation has less reverb and its
two notes start 90 ms apart. The working tone lasts 2.2 seconds.

The other sounds load in the background without delaying call readiness.
The working tone is a low A in the same voice and room. It is not loudness
normalized, so it stays quiet. `profile.earcon_assets.working` replaces it.
The loop stops immediately when the call becomes ready, is cancelled or fails.
Stopping dialing fades the loop over 25 ms to prevent a click.
The revised files fade their room tails to silence during synthesis.
A timeout at the tone duration plus 500 ms releases playback if its completion
event is missing, for example after an audio-context interruption.

Each sound can be replaced or disabled in a profile:

```toml
[profile.earcon_assets]
ready = "earcons/my-connect.wav"
ended = "earcons/my-hangup.wav"
lost = ""
```

| Key        | Event                          |
| ---------- | ------------------------------ |
| `dialing`  | Call is connecting (loop)      |
| `ready`    | First connection becomes ready |
| `ended`    | Normal hang-up                 |
| `lost`     | Connection failure             |
| `restored` | Reconnection succeeds          |
| `standby`  | Standby or silence timeout     |
| `wake`     | Return from standby            |
| `working`  | The model works on a request   |
| `done`     | A request was passed on        |

Relative file paths resolve from the global OVH directory (`~/.ovh` by default),
so the example reads `~/.ovh/earcons/my-connect.wav`. `~/` expands to the user's
home directory. Absolute paths inside the current project are also allowed
after `ovh trust`. Canonical file targets must remain inside the global
`earcons/` folder or that trusted project, including when a symlink is used.
Only the configured audio slots are served, never arbitrary file paths.

Custom files must be PCM WAV, 16-bit, mono or stereo, 8 to 96 kHz, at most 5 MiB.
The server validates their structure, type, size and location at startup.
An invalid or missing replacement emits a startup warning and uses the stock
sound for that slot. Other sounds remain available. A custom name without a
stock sound is disabled instead. A bad audio path does not prevent server startup.
Restart OVH after changing a file or profile. An empty string disables only
that sound, without fetching an asset. `profile.earcons = false` disables all
sounds. To restore a stock sound, use its built-in path, for example
`ready = "/earcons/ready.wav"` or `ended = "/earcons/ended.wav"`.

The MIT generator is `scripts/generate-earcons.ts`, with its synthesis in
`scripts/earcon-synthesis.ts`. `bun run generate:earcons` reproduces all nine
committed WAV files with Bun 1.4.5 and FFmpeg 9.0.2. An optional output directory
allows comparison without replacing them, for example
`bun run generate:earcons /tmp/ovh-earcons`. The build verifies SHA-256 values
from `apps/web/assets.lock.json`. FFmpeg is needed only for regeneration,
not to build or run OVH. No paid service or external recording is used.

`bun run check` includes free deterministic audio, controller, model and real
socket tests. It installs the pinned Playwright Chromium headless shell and
runs the browser tests. Browser hardware, acoustic timing, Bluetooth and
background behavior require device acceptance. Response and interruption latency
targets are owner-test targets, not claims established by software flush
measurements.

## HTTP and authentication

Canonical payloads and endpoint metadata live in `schemas/runtime.json`.
`bun run generate` produces TypeScript types, ID constructors' patterns, standalone
Ajv validators and `schemas/openapi.json`. The executable port interfaces reference
these generated types. `GET /v1/openapi.json` serves the generated document.

| Endpoint                       | Behavior                                                                                 |
| ------------------------------ | ---------------------------------------------------------------------------------------- |
| `GET /v1/session`              | One transactional snapshot with session, pending tasks, requests, messages and watermark |
| `POST /v1/session/connections` | Increment `client`, `provider`, `backend` or `playback`, requiring `Idempotency-Key`     |
| `GET /v1/events?after=<seq>`   | Server-sent events after an exclusive cursor                                             |
| `GET /v1/config/effective`     | Effective configuration and provenance                                                   |
| `GET /v1/settings/effective`   | Read-only browser configuration with value sources                                       |
| `GET /v1/settings/secrets`     | Provider uses, credential sources, shared references and check status                    |
| `GET /v1/openapi.json`         | Generated API specification                                                              |

All `/v1` rejections use JSON with an `error` string, including browser
sign-in failures. Known invalid inputs return 400. Unexpected failures are logged
internally and return 500 with `Internal server error`, without exception details.
Unavailable optional server services return 503. A stale backend generation during
answer forwarding returns 409. An unknown answer-forwarding outcome remains 500,
since the server cannot prove whether the backend received the answer.
Normal browser page requests still receive the HTML sign-in page.

The first runtime failure of each category, location, and error class in a
session during a UTC minute emits a `runtime.failure` event and a server log
entry. The diagnostic contains no exception text or request contents. Further
occurrences update the retained event's `count`. Live subscribers receive the
first event. A fresh report or replay from before the event reads the current
count.

Server-sent events carry `id: <seq>` and a JSON event in `data`. The
`Last-Event-ID` header takes precedence over the `after` query value. Reconnect
with the last processed sequence. A connection without a cursor starts live at
the current watermark. An idle stream sends the SSE comment line
`: ping` every 15 seconds; clients ignore comment lines, and the browser opens
the stream again after 35 seconds without bytes. Malformed or future cursors return 400. A pruned cursor
or a replay larger than `profile.event_replay_limit` returns 410. The default
limit is 10000 visible events. The browser answers 410 by dropping its cursor and
taking a new snapshot, with the existing retry backoff.

The snapshot carries `inboxVersion` (sequence of the latest inbox change in the
session's folder) and `historyVersion` (sequence of the latest transcript change
of its conversation). The browser reads the shown inbox again after every new or
resumed stream, on `inbox.changed` and when the page becomes visible, without
comparing `inboxVersion`. It reads the conversation lists, folders and the open
conversation's title the same way, on `conversations.changed` and
`conversation.title`, and the settings it shows on `config.changed`,
`approvals.mode_changed` and call events. It compares `historyVersion` with its last confirmed
value and reads the history again only when they differ. A viewed conversation
other than the snapshot's has no version and is read once per new snapshot.

The operator starts with the watermark from `GET /v1/session`. OIDC operator
events follow the selected audio session. The unauthenticated loopback operator
sees events from the current working folder. On a shared loopback listener,
local agent tokens receive only updates for their own messages and submitted
tasks. Both replay and live updates use that projection. Task events carry an
output excerpt. Retrieve the full output through the paginated result endpoint.

Changes of the working folder itself, which no conversation owns, are `FolderEvent`s:
`decision.changed`, `canvas.changed`, `canvas.present` and `senders.changed`. They have a
`folder` instead of a `sessionId` and share the sequence with all other events. Only the
user of the browser, signed in or on an open loopback server, receives them on `/v1/events`, and
only while the canvas preview is on.

After 410, a browser loads a fresh snapshot. An agent opens a stream without a
cursor, then retrieves its known message and job IDs through their direct
endpoints. Use the stream to reconcile changes during those lookups. The browser
stops on 401 or 403 and shows a sign-in hint. It requires a reload after a 400
cursor error and retries other failures with exponential backoff. Event
retention is 30 days.

The default listener binds to `127.0.0.1`. Unauthenticated mode rejects public
bind addresses, public URLs, foreign Host and Origin headers, and proxy forwarding
headers. Loopback aliases are allowed with the actual listener port.

Create a local token for each client and pass it in the Authorization header.

```sh
bun run ovh token create example-agent
bun run ovh token list
bun run ovh token revoke <id>
bun run ovh token rotate <id>
```

Create and rotate print the bearer once. SQLite stores a random token ID,
its SHA-256 digest, sender and grants. List displays the ID and
permissions. Rotation changes the digest and retains the ID. The replacement
can continue existing jobs and read earlier messages. The create command
warns if the sender name is already in use. Reissue keys created before token
IDs were introduced. An invalid bearer
returns 401, including on an unauthenticated loopback server and when the
request also carries a valid browser cookie.

Optional `auth.token_env` enrolls one configured local token at startup.
Change the environment value and restart to replace it. Revoking the
`configured` token disables the current value across restarts. Effective
configuration exposes the variable name. Database files use mode 600.

Revocation takes effect on the next authorization check. Active streams
verify the credential and its grants before sending data. A single process-wide
check runs every 100 milliseconds for idle local streams and closes connections
when their credential or grants change. Bytes already sent can still arrive.
The same rules apply to losing an OAuth access token after refresh.

A non-loopback listener requires authentication and a separate loopback API
port. A public browser uses OpenID Connect (OIDC). Its advertised origin must use
HTTPS. The HTTPS proxy must preserve the configured public Host and Origin.
A public URL never makes unauthenticated remote access acceptable.

### Browser OIDC login

Set `auth.mode = "oidc"` to protect the voice page, every static asset and
`/v1/audio` with a browser login. The browser operations listed below also use
that cookie. Local REST and MCP operations use personal bearer tokens on the
loopback API port. The public agent API is off by default.

```toml
[server]
host = "127.0.0.1" # Or a private interface reachable only by the TLS proxy.
public_url = "https://voice.example.org"
api_scope = "local"
api_port = 7879 # Optional fixed port for local agent clients. Default: 0 (available port).

[auth]
mode = "oidc"

[auth.oidc]
issuer = "https://identity.example.org"
client_id = "voice-client"
# Optional for confidential clients. The value comes only from the environment.
client_secret_env = "OVH_OIDC_CLIENT_SECRET"
allowed_users = [{ claim = "sub", value = "provider-subject" }]
session_seconds = 604800
max_session_seconds = 2592000
```

Register `https://voice.example.org/auth/callback` as the provider's redirect
URI. The provider must offer discovery, JWKS and RS256 ID tokens. The flow uses
Authorization Code with a fresh S256 PKCE verifier, state and nonce. The server
validates the signature, issuer, audience, expiry and nonce. It fetches signing
keys for each login, so new provider keys take effect immediately. The client
secret, authorization code, verifier, callback query and cookies are never logged.
The effective configuration contains only the environment variable name.
The delivery gate builds fresh voice assets before running integration tests.

`allowed_users` must contain at least one exact string claim/value match.
Use `sub` as shown above to bind access to an account at the configured issuer.
A matching subject takes precedence over other entries. Existing `email` entries
continue to work with a signed ID token from that issuer, `email_verified = true`,
and a case-insensitive address match. The legacy email entry grants access to
the provider's current owner of that address, including after reassignment.

To migrate, obtain the account's `sub` from the ID token for a sign-in to your
identity provider. Use the same OIDC client if your provider issues different
subjects to different clients. For Google, sign in with the intended account
using [Google's OAuth 2.0 Playground](https://developers.google.com/oauthplayground/).
Enter the scopes `openid email`, authorize them and exchange the authorization
code. Read `sub` from the `id_token` in the token response. Decode the middle
Base64URL segment locally and copy only the `sub` value. Keep the token out of
online decoders, logs and configuration. See
[Google's ID token claims](https://developers.google.com/identity/openid-connect/openid-connect#obtainuserinfo).

Add the subject entry alongside the existing email entry, restart OVH,
and verify a fresh sign-in before removing the email entry. Remove the email
entry and restart to finish binding access to the account. Sessions and remote
OAuth grants issued under the removed entry require sign-in or consent again.
OVH requests `openid` and adds the `email` scope only if an email entry remains.
No userinfo or refresh token is used for OIDC sign-in.
Claim names are open strings. Auth mode is a closed security selector: `none`,
`token` or `oidc`. Unknown auth modes fail at startup.
A complete Google configuration example lives in `examples/oidc-google.toml`.

OIDC always requires an HTTPS `server.public_url`, including a loopback backend.
OVH does not terminate TLS. Run a trusted HTTPS reverse proxy that preserves
Host and Origin and supports WebSocket upgrades. Only the configured public Host
is accepted for browser operations in OIDC mode. Forwarded and X-Forwarded headers
never establish trust or change the callback origin. Restrict backend access to
the proxy using loopback, a private network or a firewall. Do not expose its
plaintext listener directly to untrusted clients. The command prints the public
URL and, in local API scope, a separate `Local API: http://127.0.0.1:<port>/` line.
Provider endpoints require HTTPS, except HTTP loopback for local identity fixtures.

### Separate local API listener

`server.api_scope` accepts `local` and `loopback`. `local` is the default for
a non-loopback bind or an advertised HTTPS origin and requires authentication.
A directly bound loopback server without a public origin uses one listener by
default. An HTTP loopback URL can also use this mode. Effective configuration
includes the resolved scope and its provenance. Local software uses the
separate loopback port whenever the server has a public origin.

In `local` scope, the server opens two listeners:

| Listener  | Address                                                 | Operations                                                     | Authentication                             |
| --------- | ------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------ |
| Browser   | `server.host:server.port`, reached through `public_url` | Page, assets, login, settings and the browser operations below | OIDC session cookie on the public listener |
| Agent API | `127.0.0.1:server.api_port`                             | Local REST operations and MCP                                  | Personal bearer token                      |

By default, the browser listener returns 404 for agent API paths before checking
Host, Origin or credentials. Set up [remote OAuth](#remote-oauth-for-rest-and-mcp)
to expose the listed external agent operations. A loopback Host or forwarding
header grants no authority on the public listener.

The local API listener binds to IPv4 loopback. It accepts `127.0.0.1`,
`localhost` and `[::1]` as Host aliases with its actual port. The IPv6 alias
does not create an IPv6 listener. Origin may be absent or match an allowed
loopback origin with that port. A public or foreign Host or Origin returns 403.
Browser operations on the agent port return 404. Local scope requires
`auth.mode = "token"` or `"oidc"`.

Both listeners accept `GET` and `POST /v1/file-transfers/{secret}`, the addresses that
[file transfer](backchannel.md#files) hands out. The secret in the path is their only
permission: they need no token and no browser session, while Host and Origin are checked as
for every route.

Browser exceptions are explicit method/path pairs:

- `GET /v1/audio`, `GET /v1/session`, `GET /v1/events`.
- `GET /v1/settings/effective` for the browser operator. Its capability snapshot
  reports active tool and agent settings and their sources. It omits connection
  tokens, command lines and credentials. If this server cannot offer local
  editing, the snapshot includes a relative display path to `profile.toml`.
- `GET` and `PUT` for `/v1/settings/approvals`, `/v1/settings/earcons` and `/v1/settings/live`.
- `GET` and `PUT` for `/v1/settings/updates`. Reads show the running build and the
  state of the release check. An authenticated same-origin browser can save the
  server-wide preference with `PUT`. The server starts a background check on
  demand when enabled and shares the result across browsers for an hour.
- `GET /v1/settings/updates/notice`. It returns the newer release the server
  already knows about, its release notes address and the update command, or an
  empty object. It never contacts GitHub. The `ovh` command also checks by
  itself at start and then at most once a day, and keeps the answer in
  `state/update-seen.toml`.
- `GET /v1/settings/client-access` for the browser operator. This reports the
  authentication mode, issued token IDs and permissions, the active configured
  token ID if present, and OAuth clients with an active grant when remote OAuth
  is enabled. It never returns stored bearer tokens or OAuth secrets.
- `GET` and `PUT` for `/v1/settings/capabilities`, `POST /v1/settings/capabilities/apply`,
  `POST /v1/settings/coding-agents`, `POST /v1/settings/agent-check` and
  `PUT /v1/settings/agent-target`. These also require the local operator:
  a direct loopback request to a loopback server without `public_url`, with no
  bearer or browser sign-in identity.
- `POST /v1/requests/answer`.
- `GET /v1/conversations`, `POST /v1/conversations`.
- `GET /v1/conversations/search`.
- `GET /v1/conversations/:id`, `DELETE /v1/conversations/:id`.
- `POST /v1/conversations/:id/resume`.
- `POST /v1/conversations/:id/messages`, `GET /v1/conversations/:id/messages/:message`, and `POST /v1/conversations/:id/messages/:message/cancel`.
- `POST /v1/conversations/:id/attachments`, `GET /v1/conversations/:id/attachments/:attachment`.

The request catalog explicitly registers each method and path. Unknown
operations return 404. The public browser requires an OIDC session for operator
actions. Local agent tokens and OAuth clients can use their own messages and
jobs. Configured HTTP tools are available through voice and through MCP on a
shared loopback server in the explicit unauthenticated mode.

In Settings, open **Access to this server** to review client access. In the
local operator view you can create, renew or revoke local tokens. Only creation and renewal
return a bearer. If browser editing is unavailable, use `ovh token` on the server
for local bearer tokens. OAuth clients authorize through sign-in and consent
and revoke grants through `POST /revoke` using their OAuth client credentials.

Agent settings report the actions the active voice catalog and adapter support.
Task status remains authoritative for a particular task. The connection check
evaluates the active voice submission policy before contacting an adapter.
For Agent Client Protocol (ACP), it opens a separate process and sends only
`initialize`. The launcher may install its adapter package. The reply confirms
the protocol handshake, while account sign-in, model access and task-specific
approvals are still unverified. External MCP and direct model agents have no
configured neutral readiness check. The check never runs submission hooks.

The incoming job API requires a client with submit access and a target in that existing list.
Adding a local agent grants no external submission rights.

The local operator can select a default for new conversation tasks while OVH
runs. A conversation tool can pass `agent: null` for that default. An explicit
agent name takes precedence. Retries with the same submission key keep the
accepted target. OVH clears a default whose handoff permission is no longer
effective. Pending settings use the current route until applied. Access checks
and hooks receive the resolved target, and incoming jobs still require an
explicit name.

`api_port` defaults to 0, selecting an available port. Startup prints the resulting
address, and `GET /v1/config/effective` on the agent port reports the actual
`server.api_port` with provenance `listener` when dynamically assigned. Set a fixed
port, such as 7879 above, for persistent client configuration. Both listeners close
on shutdown. A failure to bind the agent port also closes the browser listener.

For Claude Code and Codex, configure the HTTP MCP server URL as
`http://127.0.0.1:7879/mcp` and send `Authorization: Bearer <sender-token>`.
Local hooks and REST clients use the same base address, for example
`http://127.0.0.1:7879/v1/messages/notify`. Create each sender token with
`bun run ovh token create <sender>` and keep it in the client's credential store.
To send notices or questions without an owned open task ID, see
[messages without a task](backchannel.md#messages-without-a-task).
Only the browser listener goes through the HTTPS proxy or tunnel. Keep the
agent listener on the local machine.

The unauthenticated page responds with 401 and a sign-in link. `GET /auth/login`
redirects to the provider. `GET /auth/callback` consumes a browser-bound, one-use,
five-minute transaction. The callback rejects missing or mismatched state before
contacting the provider. To bound memory, OVH keeps at most 128 open transactions.
A new sign-in at capacity replaces the oldest transaction. Two tabs starting
login together can overwrite the transaction cookie, so one attempt may fail and
need a retry. A successful new login closes audio from the old session.
It sets a fresh
256-bit opaque session cookie and always returns to `/`. Arbitrary return URLs
are ignored. The callback clears its transaction cookie and sets `no-store` and
`Referrer-Policy: no-referrer` on success and failure.

Both cookies use `__Host-` names, `Path=/`, `HttpOnly`, `Secure` and `SameSite=Lax`.
Lax allows the provider's top-level callback and links from other applications.
Cookie audio upgrades and browser POSTs require an exact Origin equal to
`public_url`. Cookie writes to `POST /v1/requests/answer` and
`PUT /v1/settings/approvals` also require `Sec-Fetch-Site: same-origin` when
the browser sends that header. Reads and the provider callback can lack
Origin, as normal browser navigation does. Cookie snapshot and event reads require
`Sec-Fetch-Site: same-origin` when Origin is absent. `POST /auth/logout` checks Origin
and clears both cookies with the same attributes, including for an expired or
unknown session. With a valid cookie it also revokes all OVH sessions for the
same allowlist identity, issuer and client, across browsers. Open event streams
and audio sockets for those sessions close immediately. The current browser's
pending sign-in is cancelled. OVH shows a signed-out page with a manual sign-in
link. The identity provider manages its own separate session.
`GET /auth/logout` has no effect. The voice page links to `/auth/session`, which
contains the sign-out form.

SQLite stores only a SHA-256 digest of the session credential, its matched
allowlist identity, issuer/client binding, idle expiry and absolute deadline.
Sessions survive server restarts. Login transactions do not. Removing an allowed
identity or changing the issuer/client invalidates its sessions on next use.
Page and asset requests and audio upgrades renew the idle window. An open audio
socket or event stream counts as activity and renews it too. The absolute deadline never moves.
The cookie lasts until that deadline while the server enforces idle expiry.
After expiry the browser must complete a fresh OIDC flow before it regains
access. OVH checks the identity token and allowlist again. The provider may reuse
its own session for that flow.

Logout, idle expiry or the absolute deadline closes associated audio sockets
with code 4401, releases their lease and closes the active provider session,
including WebRTC media. Normal network disconnects retain the existing recovery
policy. The web client returns to sign-in on code 4401, or when an upgrade fails
and a session check returns 401.

### Incoming webhook notices

`POST /v1/webhooks/notify` accepts a JSON object with two fields:

| Field      | Value                                                                                                                |
| ---------- | -------------------------------------------------------------------------------------------------------------------- |
| `event_id` | A string of up to 200 characters containing a non-whitespace character. Keep the same value when retrying one event. |
| `text`     | The notice text, containing a non-whitespace character. The runtime keeps the text as an external quote.             |

Use `Authorization: Bearer <token>` even on an unauthenticated loopback server.
Use an issued local token on a shared or local API listener. On the public
browser listener, use an access token from [remote OAuth](#remote-oauth-for-rest-and-mcp).

- On a new local installation, open **Settings**, then **Access to this
  server**. Create a token named `report-monitor` and leave job submission
  unchecked. This setup path enables the profile's
  message tools, including `conversation_updates` for spoken recall.
- When using `ovh token create report-monitor` or remote OAuth, enable
  `conversation_updates` in the active voice profile if it has an explicit
  `[profile.tools].enabled` list. Keep the existing entries and add
  `"conversation_updates"`, then restart after editing the profile. A new
  profile set up in the browser starts with a restricted tool list.

The source comes from the authenticated credential. The notice reaches the
selected conversation. Additional JSON fields, including sender, target and priority,
are rejected.

```sh
curl --fail-with-body http://127.0.0.1:7879/v1/webhooks/notify \
  -H "Authorization: Bearer ${OVH_WEBHOOK_TOKEN}" \
  -H 'Content-Type: application/json' \
  --data '{"event_id":"report-8","text":"The analysis is ready."}'
```

Set `OVH_WEBHOOK_TOKEN` through the sender's credential store and use the
address of its configured listener. The sender needs to support this format
and bearer authentication. A sender with a fixed, different format needs a
translation outside OVH.

HTTP 200 returns `{"message_id":"msg_..."}` after the silent notice is stored.
The receipt confirms storage only. The receiver starts no call or model
request. In that conversation, a caller can ask what the source
reported and the model can read the quote through `conversation_updates`.

With the same authenticated source, event ID and text, a retry returns
the original receipt after a restart. Another source can use the same event
ID. Direct REST and MCP notices have separate retry keys. Reusing the event ID
with changed text or after the selection moved to another conversation
returns HTTP 409. Deleting the conversation retires its accepted event IDs, so
a later request cannot recreate those notices. Invalid payloads return HTTP 400.
Missing or invalid bearer credentials return HTTP 401. A browser session alone
returns HTTP 403.

### Remote OAuth for REST and MCP

Enable remote access with the single `auth.remote_oauth.enabled` switch. Its
default is false. Use an OIDC profile with an HTTPS `server.public_url` and
the separate local API port. Proxy only the browser listener and keep its
origin private when the proxy enforces request limits.

```toml
[auth.remote_oauth]
enabled = true
encryption_key_env = "OVH_OAUTH_ENCRYPTION_KEY"
redirect_uris = ["https://connector.example/callback", "http://127.0.0.1/client/callback"]
# Add a registered client ID here to let that client submit agent jobs.
agent_submit_clients = []
```

Set the named environment variable to a stable 32-byte random key encoded as
unpadded base64url. Store the key separately from the database. Keep it across
restarts. An absent, invalid or mismatched key prevents startup with remote
OAuth enabled. Client metadata, client secrets, authorization code data and
grant identities use authenticated encryption. Access tokens, refresh tokens
and authorization codes are indexed by their digests.

Copy the exact HTTPS callback from the connector's setup page into
`redirect_uris`. For native clients, configure an HTTP loopback URI with the
client's exact host and path. Its port may vary. The authorization code records
the actual callback, including the port. The client presents that same URI
when exchanging the code. See the [ChatGPT connector authentication guide](https://developers.openai.com/plugins/build/auth)
and [Claude custom connectors guide](https://support.claude.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp)
for their setup flows.

The [MCP authorization revision 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)
defines discovery and token usage. The public `/mcp` path uses
`/.well-known/oauth-protected-resource/mcp` and
`/.well-known/oauth-authorization-server`. The latter advertises dynamic client
registration, Authorization Code with S256 Proof Key for Code Exchange (PKCE),
refresh and revocation. Registration supports public clients and client secrets
in the token form body. The browser signs in through the configured OIDC
provider and explicitly approves the particular client before OVH issues a code.
The token audience is the configured HTTPS `/mcp` URL. The same access token
opens the following operations on that service:

- MCP over Streamable HTTP on `/mcp`, including discovery, own messages and
  own agent jobs. Task subscriptions stop when the access token expires or its
  grant is revoked. Reconnect with a current access token.
- REST `POST /v1/messages/notify`, `/v1/messages/ask`, `/v1/messages/get`
  and `/v1/messages/cancel`.
- REST `POST /v1/webhooks/notify` for silent notices with an explicit grant.
- REST `POST /v1/call/control`, and `call_control` over MCP, to hang up and to
  press the call keys. See [call control](#call-control).
- REST `POST /v1/agents/submit`, `/v1/agents/status`, `/v1/agents/result` and
  `/v1/agents/cancel`.

Each registration has its own sender and job owner. Refresh preserves both.
The `oauth:` sender prefix is reserved for these registrations.
Set `agent_submit_clients` to explicitly grant both transports the right to submit
jobs for that client. The profile's agent and approval rules still apply. The
public API has no access to effective configuration, incoming agent events,
configured HTTP tools, browser settings or secrets.
Inbound notices and questions outside an open task need no extra permission;
see [messages without a task](backchannel.md#messages-without-a-task).

The service limits requests per endpoint across all clients. By default,
`/register` accepts 12 requests per minute. This leaves room for connector
retries while slowing new database writes. `/authorize`, `/token` and `/revoke`
each accept 60 requests per minute to leave room for active connectors. The
limits reset each minute, and excess requests return HTTP 429 with
`Retry-After`. Discovery remains available. The limits use no forwarded address
headers. Clients share each endpoint's quota, so one caller can exhaust it and
temporarily delay other connectors. A public deployment can enforce per-IP
limits at its trusted proxy to reduce that risk.

Set `register_per_minute`, `authorize_per_minute`, `token_per_minute` or
`revoke_per_minute` under `[auth.remote_oauth]` to change the limits. Zero
disables the corresponding limit. `pending_client_limit` and
`confirmed_client_limit` default to 64 and 512. The separate caps reserve room
for approved clients while bounding registrations waiting for consent.
Zero disables the corresponding cap.

Unused registrations expire after five minutes by default, which matches the
consent window. Set `pending_client_seconds` to change that lifetime or set it
to zero to keep pending registrations indefinitely. Confirmed registrations
expire after 30 days of inactivity, refreshed by successful authorization-code
or refresh exchanges. Set `client_idle_seconds` to change that lifetime or
set it to zero to disable idle expiration. OVH purges expired registrations on
startup, every minute and during registration and authorization activity.
Existing registrations keep their stored expiry until renewed.

New confidential clients receive `client_secret_expires_at = 0` by default. Their
secrets stay usable for the registration's lifetime so active connectors can
keep using their original credentials. Unused and idle registrations still
expire under the lifetimes above. Set `client_secret_seconds` to a positive
value when connectors support registering again after secret expiration. It
sets the absolute lifetime of newly issued secrets. Existing registrations
retain the expiry in their registration response. Public clients use proof key
for code exchange (PKCE) and receive no secret. If a replacement client needs
job submission, update `agent_submit_clients` with its new ID.

Authorization
codes last up to two minutes and work once. A repeated exchange with valid proof
revokes the grant created by the original exchange. Access tokens last up to five minutes.
A successful refresh replaces the previous access and refresh tokens. It also
closes subscriptions authenticated with the previous access token. A grant expires after
seven days without refresh or 30 days after authorization, whichever comes first.
Reusing a rotated refresh token revokes the grant and its access tokens. Clients
request `refresh_token` in the registration's grant types to receive refresh tokens.

### Deploy with Google Workspace and Cloudflare Tunnel

1. Use [the Google example](../examples/oidc-google.toml). Set `server.public_url`
   to your HTTPS hostname and keep `server.host` on `127.0.0.1` with
   `api_scope = "local"`.
2. In your Google Workspace organization's dedicated Cloud project, select
   **Internal** in Google Auth Platform > Audience. Create a **Web application**
   client. Add the exact authorized redirect URI
   `https://voice.example.org/auth/callback`, using your own hostname. Supply
   the client ID in the config and the client secret in the OVH process
   environment. See Google's [consent setup](https://developers.google.com/workspace/guides/configure-oauth-consent)
   and [OpenID Connect setup](https://developers.google.com/identity/openid-connect/openid-connect).
3. Use a `sub` entry for the Google account you want to allow. Existing Workspace
   email entries continue to work with the fixed Google issuer and verified
   email. Follow the allowlist migration above to bind existing access to the
   account. The Internal audience limits Google consent to the organization.
4. Create a remotely managed Cloudflare Tunnel and publish the hostname with
   service URL `http://127.0.0.1:7878`. Preserve the public Host and browser
   Origin. Run the connector separately from OVH with its tunnel token supplied
   as `TUNNEL_TOKEN` through the connector's environment:

   ```sh
   cloudflared tunnel run
   ```

   Cloudflare terminates public TLS and carries HTTP and WebSocket traffic.
   OVH handles Google sign-in directly. Leave Cloudflare Access disabled for
   this hostname. Publish only the browser listener through the tunnel and
   leave inbound ports closed. See [Cloudflare Tunnel setup](https://developers.cloudflare.com/tunnel/get-started/)
   and [connector run parameters](https://developers.cloudflare.com/tunnel/reference/run-parameters/).

5. Apply sign-in and general request rate limits at Cloudflare. OVH does not
   throttle sign-ins or general browser requests. In Cloudflare Security rules,
   create a rate limiting rule for the login start and callback. Use **IP** as
   the counting characteristic and a short mitigation timeout. An example
   match expression is:

   ```text
   (http.host eq "voice.example.org" and http.request.method eq "GET" and
     http.request.uri.path in {"/auth/login" "/auth/callback"})
   ```

   Start with 10 requests per 10 seconds per IP if supported by your plan.
   Use HTTP 429 for throttled requests. For general traffic, use a separate
   hostname-wide rule with a higher threshold. Cloudflare counts visitor
   IPs at the edge. OVH ignores `CF-Connecting-IP`, `Forwarded` and
   `X-Forwarded-*` for browser trust. Avoid recording callback query strings,
   cookies or authorization headers in edge or proxy logs. See [Cloudflare rate limiting rules](https://developers.cloudflare.com/waf/rate-limiting-rules/create-zone-dashboard/).

## Durability and generations

The core applies schema steps in order. Each step commits its schema changes and
its version number in one transaction. If a step fails, SQLite rolls back that
step. The next open resumes from the last committed version.
WAL and foreign keys are enabled. Only the platform implementation imports `bun:sqlite`.

Every state write and its event share one SQLite transaction. Sequence numbers
are assigned by SQLite and do not reset after retention deletes all events.
Listeners run only after the outer transaction commits. A disconnected consumer
cannot roll back committed state. Snapshot and watermark are read together.
Event readers fetch rows on demand using their cursor. The runtime removes
events older than 30 days in bounded batches while it runs. The transcript
and effect correlation records have independent lifetimes.

Idempotency stores the first result in the same transaction. Keys are scoped by
sender, operation and working folder. A retry returns the saved result.
Reusing a key for another payload returns 409. This mechanism covers local state
mutations. Future external effects need their own provider correlation and
reconciliation. It does not make an arbitrary network call transactional.

Each attach increments its connection generation. Old client, provider and backend
generations fail `Store.accepts`. Playback has its own epoch. The voice relay uses a durable claim and hashed resume token.

Three identities separate late signals from current ones. The `callId` names the call. A claim
without a valid resume token starts a new call, and a valid resume keeps it. A message, a request
and a delivery attempt record the call they belong to. `providerGen` names the provider connection.
A receipt from an older connection ends its attempt and changes nothing else. The playback epoch
names what plays now. A message received after hangup or connection loss also carries
`betweenCalls`: it may enter the resumed call or the one call that follows, never a later one.
When the caller resumes deferred items, the message names the last earlier attempt in
`resumedAfter`. Earlier attempts no longer count, and their late receipts change nothing. There
are no separate delivery, message or next-call counters. State database version 21 maps the
stored counters onto call IDs. Data that no known call matches is stale and is never delivered.
`ClientLease` owns only the current socket after that claim succeeds.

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

The OpenAPI comparison and the commit secret scan use the same Git revision.

- A GitHub pull request uses the target revision from the event as the merge
  base on GitHub's test merge. A checkout of the contributor branch uses its
  common ancestor with the target instead.
- A GitHub push to `main` uses the branch tip from before the push, including
  when the push contains several commits.
- A local check uses the merge base with `upstream/main` when an `upstream`
  remote is configured. The check reports when it falls back to `origin/main`.
  In a fork, add the main project repository as `upstream` and run `git fetch upstream main`
  before checking. In a direct clone, run `git fetch origin main`.

The check needs enough Git history to resolve that revision and read its
OpenAPI document. Lint flags `legacy` and `compat` as standalone terms.

Coverage floors follow the architecture: core state is 95% lines/functions/
statements and 90% branches, config/tools 90% and 85%, adapters/API 85% and 80%.
Generated validators and type-only contracts are excluded by named paths.
Istanbul records branch coverage while running entirely on Bun.

### API removals

OVH is Alpha, so a public operation, field or parameter can be removed at once.
There is no notice period and no deprecation step. Name the removal and its
replacement in the release notes.

The static check compares `schemas/openapi.json` with the baseline through
`oasdiff` and fails on a break, so none happens by accident. To approve an
intended break, add it to `scripts/oasdiff-errors.txt`. Add a `#` comment with
the public issue or pull request link and explain why the change is acceptable
and how callers can adapt. Follow it with one line per finding using this format:

```text
ISSUE-ID <exact oasdiff ignore message>
```

Use the tracked issue ID and copy the exact ignore entry from oasdiff. An entry
only serves the pull request that adds it. After the merge the baseline holds
the change, and the entry has no effect. Delete old entries and their comments
when convenient. The check rejects malformed entries.

## Agent control

`profile.agents` names backend configurations. Selectors are open strings. This
runtime installs `acp`, `builtin` and `external-mcp`. Unknown selectors fail before
starting a process. The bootstrap accepts additional backend factories through a
runtime registry. Agents start lazily, independently of the voice connection.

For a local ACP task, a voice or typed conversation can preview a directory with
`agent_working_folder` before calling `agent_submit` with `working_folder`.
A bare name matches the directory names of the configured agent folder, the
service's working folder and existing trusted folders, ignoring case. With
several matches, the preview returns the full candidate paths so the user can
name the intended parent folder. A path can also name an existing directory
outside that list. Use an absolute path, a path beginning with `~/`, or a
relative path such as `./website` from the conversation folder. A missing path
or a file fails without starting the task.

The preview and submission take separate tool rounds so the destination can be
announced first. The submission records `workingFolder` when accepted, and
status and result reads continue to show it. The process and ACP session use
that folder, including after a queue wait. The conversation keeps its original
folder, sources and hooks. Local ACP permissions show the task folder and use
the normal approval rules. Source translation still resolves configured rule
and skill paths from the original launch folder. Selecting a working folder
does not add it to `trusted_folders`.

An omitted folder uses the configured default for a new task. Continuing a
recorded ACP session inherits that task's folder and rejects a different one.
When the configured default is a symlink, ACP keeps that alias in its session
path while the runtime records the resolved directory. An explicitly selected
path for a new task uses the resolved directory for both. Continuing a session through an
alias requires that it still point to the recorded directory.
Older records without a stored folder use the configured default. Replaying a
submission with the same idempotency key and arguments returns the original
acceptance. Reusing the key with a changed selector conflicts. External HTTP
and MCP job submissions do not accept the folder selector.

### Model and effort for one task

`agent_submit` takes an optional `model` and `effort` in the caller's words.
This applies to voice, typed conversations, REST and MCP alike. Without them
OVH sets nothing: the agent keeps its own configuration, or `acpSession` from
the profile. A named value wins over `acpSession`. OVH sets the model first,
because the effort levels depend on it.

A value matches an offered ID, its name, or the same words and version numbers.
"ChatGPT" reads as "GPT", a provider prefix may be left out, and "extra high"
reads as `xhigh`. Only a single hit counts. When a list of up to 20 models
holds no such hit, OVH waits three seconds for a fuller one and then reads it
again, because some agents load their list after the session opened.

A task that cannot use a named value fails before its prompt, and the agent's
effort or model is never replaced by another one. `rejectionDetail` names the
setting, the request, the reason, up to five candidates and the total. The
reason is `unsupported`, `unavailable` or `ambiguous` with `rejectionCode`
`session_settings_unavailable`, or `unconfirmed` (the agent reported another
value after it was set) with `session_settings_failed`. `status` with
`view: "acp"` shows the whole list.

For an ACP task, `ran` holds the model and effort the agent reported last, or
`not reported`. A built-in task names the model of its profile. An agent with
only the older `models` list confirms a model by accepting the call. Continuing a task keeps its named values unless new ones are
given. The built-in agent runs the model of its profile and refuses another
model or an effort. External agents offer no choice. An agent may keep a model
beyond the task: OpenCode without a configured `model` uses it for later
sessions too.

### Model and thinking per agent

Settings holds a model and a thinking level per ACP agent, saved in
`state/preferences/agent-models.toml` and read when a task starts, so a change
needs no Apply. The order is the task's value, then the saved one, then
`acpSession`, then the agent's own default. A saved value is an ID from the
agent's list and is never matched by name. A saved model that is not offered
fails the task before its prompt, with `rejectionDetail.saved`. So does a saved
level that the model in use lacks, unless the task named another model: then
the level stays at the agent's default.

`GET` and `PUT /v1/settings/agent-models` read and replace the choices.
`POST /v1/settings/agent-options` reads what one agent offers: a process of its
own, a session without a prompt, then `session/delete` where the agent has it,
and the process ends, also after a failure or when the request is dropped. One
such process runs at a time, outside `agent_process_limit`. Nothing is stored.
All three need a signed-in operator, from any address. Connected agents and the
voice model have no access. Commands and environment variables stay local.

### Keys per agent

An ACP agent can get keys that no other process gets. The profile field
`env_secrets` maps a variable name to a reference, never to a value:

```toml
[profile.agents.pi.env_secrets]
OPENROUTER_API_KEY = "secret:agents/pi/OPENROUTER_API_KEY"
# or take a variable of the server: DEEPSEEK_API_KEY = "env:DEEPSEEK_API_KEY"
```

`secret:` names an entry of the profile's `secret_store`. Keys entered in
Settings are saved there too, and `state/preferences/agent-keys.toml` holds only
their references. OVH reads a value just before it starts the process of that
agent, after `env_allow` and `env`. A missing value starts nothing: the task
fails with `rejectionCode: "agent_key_missing"` and `rejectionMessage` names the
key. A change applies to the next task without Apply.

In every line that the agent writes to OVH, on the protocol and on stderr, the
exact value becomes `[redacted]` before the protocol record, the history, the
diagnostics and the answer exist. A value that the agent rewrites or splits over
several text parts is not found, and OVH does not see what the agent stores
itself.

The key goes to this process only. That is no protection against hostile local
processes, which run with the rights of the server, and the agent can pass the
key on to its own MCP processes. A sign-in stored in Pi or OpenCode wins over the
key. Goose also needs `GOOSE_PROVIDER` and `GOOSE_MODEL`, in `env` or in its own
configuration. Without them it opens no session: the task fails with
`rejectionCode: "agent_setup_missing"`, and `rejectionMessage` and the agent page
say what to set.

The agent page lists `OPENROUTER_API_KEY` for Pi, OpenCode and Goose, plus what
the profile declares. `GET /v1/settings/secrets` reports each key as set or
missing and never returns a value. `POST /settings/secrets` with the reference
`agent.<name>.<VARIABLE>` saves one, and `DELETE /v1/settings/secrets` removes
it. A signed-in operator may do this from anywhere for the listed variables.
Naming another variable is as powerful as a command and needs the operator at
the server. With `secret_store` set to `op` or `env`, OVH cannot create an
entry: there the page lists only the variables that `env_secrets` declares. A key
whose entry something else uses too can be replaced but not deleted here. Removing an agent in Settings deletes the keys that Settings stored
for it. Connected agents and the voice model have no access.

```toml
[profile.agents.codex]
backend = "acp"
harness = "codex"
command = "/path/to/codex-acp"
args = []
rules = ["selected-rules.md"]
skills = [".agents/skills/test-helper/SKILL.md"]
startTimeoutMs = 30000
# Omit requestTimeoutMs and operationTimeoutMs for no fixed end.
# requestTimeoutMs = 300000 # optional question deadline
# operationTimeoutMs = 900000 # optional task deadline
idleTimeoutMs = 7200000 # two hours without ACP events
```

Install the optional executable separately with
`bun add --exact @agentclientprotocol/codex-acp@2.14.0` in a tooling directory.
OVH checks ACP v1 and a nonempty session ID, independently of vendor versions. This is an external
executable, not a production dependency of OVH. Its existing CLI login stays in
its owning credential store. No login, permission bypass or credential import
is performed by OVH.

The Codex process inherits an allowlist of login and runtime paths (including `HOME`
and `CODEX_HOME`), locale and temporary-directory settings. Server API keys and
OVH tokens are excluded. MCP environment values are passed only in their declared
server configuration.

For a generic ACP executable select `backend = "acp"`. Set `command` to one
program and `args` to its argument array. `env_allow` contains extra host variable
names only. Values stay in the platform process boundary. Profile validation
rejects reserved `OVH_*` names, including `OVH_SECRETS_*`, and `CODEX_CONFIG`,
case-insensitively. Unselected server secrets are not inherited. Base login and
runtime paths remain available. `effect_guarantee` accepts only `opaque`, also
the default. A profile cannot upgrade ACP to observed or gated execution.
`minimum_effect_guarantee` still expresses a requirement and can reject ACP.
Optional `harness` selects the native launch policy independently of `command`.
Use `claude-code` for Claude or `codex` for Codex. Optional `harness_model`
supplies a native default through `ANTHROPIC_MODEL` for Claude and process-local `CODEX_CONFIG.model` for Codex. Missing means no model
override. Unmapped model policies fail before spawning. Other harnesses can
select models through explicit args or environment defaults.

`env` supplies fixed non-secret strings. It is separate from inherited
`env_allow` names. Fixed values override inherited values, then the dedicated
model field wins. Credential names, reserved names and common credential value
formats are rejected. Optional `session_meta` becomes `session/new._meta` and
uses the same recursive restrictions. No metadata is added when omitted.
These are native defaults, not stronger effect guarantees. Standard profiles
respect each CLI's own settings. The Claude example includes a commented
isolated alternative; none of those overrides is active by default.
Each ACP task owns a fresh process. The default limits are two active tasks per
agent and four direct ACP children across the runtime; additional tasks queue. See [the launch examples](../examples/acp/README.md) for all
five CLI profiles and their verification status. Windows remains untested.

ACP agents load rules and skills through their native discovery. OVH does not
translate sources into Codex settings by default, including direct launch-port
calls. A `harness_model` override adds a model entry to `CODEX_CONFIG`.
OVH also adds a process-local Codex project trust entry when the agent starts
in the OVH service's working folder or in a folder listed in global
`trusted_folders`. OVH always grants this launch trust to its service folder.
Loading that folder's OVH project configuration still requires `ovh trust`.
For agent launch, trust entries expand `~/`, resolve relative to the global
configuration directory, and match the canonical folder.
Other folders receive no trust from OVH. Codex ACP uses the app server, which
starts outside Git without the `codex exec` option `--skip-git-repo-check`.
Claude Code ACP starts through the Claude Agent SDK without a folder trust
dialog. Without explicit folder trust, Claude Code withholds project
`permissions.allow` rules and `permissions.additionalDirectories`, subagent
frontmatter hooks and inline MCP servers, project `@skills-dir` plugins and
`extraKnownMarketplaces`, and MCP server `headersHelper` commands. Operators
can open Claude Code interactively in the folder and accept its trust dialog
once, using the same Claude configuration as the OVH agent.
See [Claude Code workspace trust](https://code.claude.com/docs/en/permissions#project-allow-rules-and-workspace-trust).
Pi keeps its native launch behavior.
General ACP startup passes no live-provider credential. Command resolution
(PATH, PATHEXT and `.cmd` shims) uses cross-spawn in the platform layer.
Process-tree termination is platform-specific there too.

To pass OVH rules and skills to Codex, set
`profile.agents.<name>.translate_sources = true`. This option emits
a source diagnostic because it overrides native developer instructions and skill
settings. Its `rules` and `skills` selections override the resolved OVH defaults.
These selections have no effect when translation is disabled. Other harnesses
continue native discovery. No project files are overwritten.

Claude Code, Codex and Pi default to the working folder of the OVH service.
Set `profile.agents.<name>.cwd` to override the agent's starting folder.
Relative overrides resolve from the service's working folder. The starting
folder and the agent's file permissions are separate.

Codex ACP normally selects Auto review with the workspace-write sandbox,
unless its native permission profile or managed policy selects another mode.
It can read outside the workspace within the operating system's permissions.
Writes are sandboxed to the workspace and allowed temporary directories.
Auto review can handle requests inside Codex. For a profile that should
send requests for out-of-workspace writes to OVH, use the Codex ACP
`workspace-write` session mode (`profile.agents.<name>.acpSession.mode`).
That mode uses on-request approvals with the user as reviewer.
OVH's Ask first policy applies to permission requests the agent sends to OVH.

Claude Code's Manual mode allows reads in its working directories and asks
for other reads or edits unless its configured rules allow or deny them.
A separate setting can block reads outside working directories. Claude's
optional shell sandbox can also block an approved shell write. For a known
project, the adapter accepts additional working directories through
`session_meta.claudeCode.options.additionalDirectories`. This extends the
workspace for native file tools, whose edits still follow Manual mode and
configured permission rules.

Profile MCP declarations
still reach ACP `session/new`, independently of source translation. Selected
stdio and HTTP MCP sources preserve named
environment variables. A server with `oauth = true` is not passed to an agent:
OVH keeps that sign-in and hands it to nobody, so the agent needs its own setup
of the server and its own sign-in. That includes HTTP servers imported from a
Codex file without `bearer_token_env_var`, which OVH marks `oauth = true`.
Declarations set in `profile.agents.<name>.mcpServers` pass as written. Unsupported declarations and tool filters fail instead
of silently broadening access. Processes have an ACP silence guard, a configurable
process pool, bounded stderr and JSON-line framing.
Shutdown sends cancellation, closes stdin and terminates the process group,
with a one-second kill fallback. An abrupt kill of OVH itself can leave an
orphaned backend process. An adapter that exits on its own still receives
process-group cleanup. Tasks and questions have no fixed end by default.
`operationTimeoutMs` and `requestTimeoutMs` opt into fixed deadlines; omission
disables them. An explicit operation deadline includes waiting for
user answers. `idleTimeoutMs` defaults to two hours without an ACP session event,
resets on session events and pauses while questions await an answer. Zero disables
this guard. Silence emits one pause-priority notice using `profile.strings.agent_silent`
and exposes `silenceMs` in task status and result. The process and task keep running.
The next session event clears the warning. Silence never sends `session/cancel`.
After explicit cancellation, silence may close the connection and report `unknown`
if the agent has not confirmed cancellation.
ACP startup waits until readiness, failure, or cancellation. A positive
`startTimeoutMs` sets a whole-start deadline from admission. Omission or zero
disables it. Exceeding an explicit operation deadline yields `unknown`.

Agent tools register through the tools increment's single tool dispatch path:
`agent_list`, `agent_start`, `agent_submit`, `status`,
`agent_cancel` and `answer`. Submission returns an
`accepted` task ID with `startState: starting` before execution. The durable task
state is `starting`. Acceptance alone must be described as starting, never running.
Only backend acceptance with `startState: confirmed` and a nonblank
`backendSessionId` permits `running`. ACP uses the ID returned by `session/new` or the explicitly loaded session ID,
then submits the prompt. The built-in loop uses its locally registered task ID
as its run reference, without claiming a native process session.
Confirmed starts remain silent and can be queried through `status`.
A failed start sets `startError` from `profile.strings.agent_start_failed` and
uses the existing pause-priority back channel. No separate successful-start
notification is spoken. Status and results come from records and
backend observations. Cancellation is only `requested` until ACP reports a
cancelled turn. A lost connection becomes `unknown`. A later explicit submission starts a fresh
agent. Delayed reads and progress cannot overwrite waiting input, cancellation or
terminal task facts. Backend refusal and output-limit stops are failures. A repeated submission key
returns its original task and never automatically repeats an uncertain effect.

`PendingInputs` is the shared port for ACP and MCP questions. It stores source,
correlation, question, complete action details, original option IDs, labels,
kinds and optional expiry. Questions without `expiresAt` stay open until answered
or cancelled. Form questions retain their schema. `answer` accepts
an exact `option_id` or a JSON object in `content_json` for forms. This string
keeps its tool schema compatible with strict Responses tools. It rejects invented options.
Decline chooses the backend's `reject_once` option. It never silently chooses
`reject_always`. Cancellation expires pending input and answers open backend
permissions with `cancelled`; late requests receive cancellation too. Timeout
returns backend cancellation. An answer is committed
once before forwarding. A lost forwarding response records uncertainty and
never repeats that effect automatically. A failed forward stores
`forward_failed: true`, and duplicate or concurrent answers return that failure
rather than success. Scoped approvals repeat only genuine single-use backend answers, as described under Spoken approval scopes.

The voice and web app receive complete questions, details and exact option IDs.
The attention envelope carries the full pending records.

`POST /v1/requests/answer` exposes the same answer operation for scripted clients
and for the signed-in web app. The web app shows the action and available scopes
before a tap. It sends typed answers to agent questions through the same endpoint.
It accepts canonical `RequestAnswer` fields (`requestId`, `outcome`, optional
`optionId`, `text`, `content`). REST accepts `answered` and `declined` only;
`timeout` belongs to the runtime. Repeating the same choice returns the first
answer. A different choice returns 409 and tells the browser which choice took
effect. A server restart expires orphaned backend questions and marks disconnected
running tasks `unknown`, as specified in [the recovery matrix](recovery-matrix.md).
Durable back-channel `ask_user` questions survive restart and have no expiry by
default; callers may still set `expires_in`. Voice-provider reconnects preserve
agent questions. Lost ACP connections cannot reattach or forward answers after a
server restart. The runtime does not repeat tasks or committed answers.

External sessions use an injected `McpCall` port. The adapter has no default
operation deadline; an explicit `operationTimeoutMs` still limits a mapped RPC.
The MCP transport retains its separate server `timeout_ms` setting. Accepted
external tasks have no runtime lifetime deadline. If the client also supplies
`discover(server)`, OVH discovers each server before its first invocation and
shares concurrent discovery. Failed discovery never invokes the tool. A later
explicit task can retry discovery after login. The MCP client owns catalog and
authentication behavior. An operation maps to one canonical name from tool
discovery:

```toml
[profile.agents.session]
backend = "external-mcp"
sessionRef = "configured-session"
sender = "session-sender"

[profile.agents.session.operations]
submit = "sessions__submit"
status = "sessions__status"
result = "sessions__result"
cancel = "sessions__cancel"
answer = "sessions__answer"
```

Fixed arguments are `session` plus `taskId`, `prompt`, `idempotencyKey` for
submission, `taskId` for status/result/cancel, `taskId` and `prompt` for steering,
and `answer` for request answers. Submission returns `{ "state": "accepted" }`.
An optional `sessionId` must be a nonblank string equal to the attached
`sessionRef`. That response confirms the session. Without it, acceptance remains
`accepted` with `startState: unconfirmed`, under the backend's `opaque` guarantee.
It produces no start error or success notification. Progress or a status of
`running` alone cannot promote that unconfirmed task to `running` in core.
A failed submit, invalid supplied ID or timeout before any acceptance produces
`unknown` and a start-error notification, because remote effects may have occurred.
Late replies cannot establish a successful start after its deadline. No submit
is automatically repeated. The repository includes an example mapping, not an
executable wrapper. A user-provided wrapper may return its verified ID.
Status returns a canonical `state`. Result returns `output`. Invalid responses
or timeouts produce `unknown`. No mapping expression language is evaluated.
`examples/external-sessions/profile.toml` illustrates an application-specific mapping to a
user-provided MCP wrapper, without bundling or controlling any real session.
`POST /v1/agents/events` accepts canonical `AgentEvent` with `Idempotency-Key`.
The bearer sender must match the configured sender. On unauthenticated loopback,
configure sender `local`; this is a convention, not authenticated identity.
Agent ID, task ID and backend generation fence foreign or stale events.

The bootstrap exposes `agents`, `inputs` and `attention`. It registers agent
functions in the shared tool service and passes its read-only `ResolvedSources`
to agent factories. External session control accepts the shared `McpCall` port
until the separate MCP client is installed. There is one Live tool dispatch path. `AttentionSignal` signals readiness and
reads its count/summary from durable task and request records. Actual spoken
notification delivery and provider waking belong to the pause-policy increment;
readiness does not claim that speech was heard. See [agent acceptance](agent-acceptance.md)
for the real backend evidence and the remaining integration boundary.

## Tool service (4a)

The Dispatcher receives local `bash`, `read`, `write`, `edit`, `glob`,
`grep` and `web_fetch` functions. The adapter’s `responsesModel` selects its model.
The default hosted `web_search` tool runs inside the same Responses delegation.
No extra standalone model request is made by OVH for search.

```toml
[profile.tools]
enabled = ["bash", "read", "write", "edit", "glob", "grep", "web_fetch", "web_search"]
timeout_ms = 600000
live_wait_ms = 12000
live_progress_ms = 2000
output_bytes = 65536
search_backend = "openai-hosted"

# Optional operational restriction for file tools, not a sandbox:
# [profile.tools.files]
# root = "."
```

Omitting `enabled` enables the installed local tools. An empty list disables
local tools, including subsequently registered agent and MCP functions.
`search_backend` selects an implementation. The installed selectors are
`openai-hosted`, `builtin` and `disabled`. An unknown selector fails at startup.
`builtin` requires `profile.tools.search` and routes search through the local
tool gate. Use the same search profile in Client and Responses delegation.
See [web search](web-search.md) for the opt-in hosted search configuration.

In Ask first mode, `bash`, `write`, `edit`, `web_fetch` and local
`web_search` open a permission request in voice calls, typed conversations and
built-in agent tasks. For Live calls, the provider receives
`approval_required` and the request ID. The call stays in `waiting_input`
until the decision. An approved call enters the execution queue and passes
`pre_tool` before it becomes `running`. The final outcome appears in the
journal and conversation. See [Approval mode](approval-mode.md#built-in-tools).

Local tool results pass through the core external-envelope boundary and SQLite
before `submitToolResult`. The envelope carries source, kind, ID, UTC time and
an explicit external-content marker. Success, denial, unavailable tools, invalid
arguments, errors and timeouts all use this boundary. Sources use `tool:<name>`,
`file:<absolute-path>`, `web:<final-url>` and `hook:<command>`.

Both Live timers start when the authorized tool begins running. Time spent
waiting for approval or for an earlier tool does not count. After
`live_wait_ms`, the provider gets a pending result and later tools can start.
The original effect continues under its existing execution deadline. A later
write can run concurrently with that effect. OVH no longer guarantees the
order of those writes, including after a provider reconnect.
Set `live_wait_ms = 0` to leave the provider waiting for the normal result.
Set `live_progress_ms = 0` to disable the spoken progress update. Profiles can
override `tool_progress` and `tool_pending` under `profile.strings`. German
language profiles use the corresponding keys ending in `_de`.

The journal and the back-channel record the deferred outcome together. The
back-channel delivers it during a pause, or the conversation retains it if
the caller hangs up. If the transport leaves delivery unconfirmed, OVH attempts
to speak the result at most once and keeps it available in the transcript.
An unfinished detached effect cannot resume after a server restart. Its
journal entry becomes `unknown`, and its result is no longer available. A
start marks the unfinished voice calls of every conversation in the folder
`unknown`, also when no runtime has loaded that conversation. A call that never
started becomes `cancelled`. A conversation with an open remote MCP task loads
its runtime at start. Recovery repeats a request that has no task ID yet with its
own key and polls a task that has one. A peer that already finished the request
answers the repeat with its stored result, and OVH delivers that result once.

**Sent MCP requests.** An outbound MCP call has a lifecycle of its own, apart
from the provider session. The effect gate asks for a hand-over in the last
synchronous step before the request goes to the MCP SDK, after the journal
entry. The check and the SDK call share one turn. The
`dispatch_started` observation follows the SDK call, so no provider event can
fall between the hand-over and the request. Before that step, a provider
change cancels the call, also while it still connects or discovers. The journal records `cancelled` with delivery
`not_sent`, the peer sees zero requests, and no recovery entry stays open.
After that step, no provider event cancels the request. This covers a close for
any reason, a new provider connection, a model-side cancellation such as a
barge-in or the end of a tool round, a final provider loss, a hangup, the end
of the reload window and a switch to another conversation. The request
continues without a model. Its result goes once to the conversation that sent
it, as a back-channel message, and never to another conversation. A call that
finishes after its model is gone is announced there once instead of being
dropped. Hanging up only ends the voice output. An explicit `mcp_task_cancel`
still ends a Task that has a handle. Before the handle exists, it reports
`unavailable`. The change covers MCP calls only. Local tools keep their
interrupt rules.

A new provider session learns about open calls from the state brief, which the
startup context admits before any history. It lists unfinished calls and every
Task that the peer still works on. The core profile tells the model not
to send such a call again but to say its status. OVH has no server-side rule
that blocks a repeated request. If a model ignores that instruction, the peer
can receive a second message. OVH accepts this rare risk. It also does not
report whether a provider adapter buffered or rejected the announced result.

**Hosted search boundary.** The provider automatically delivers search content to
its Dispatcher as tool output, before OVH can wrap it. OVH logs completed
`web_search_call` metadata and any returned sources as an external envelope with
source `gpt-live:web:hosted-search`. Provider-hosted search cannot be intercepted by local
`pre_tool` hooks. Disable hosted search when local interception is required.
[The Live delegation guide](https://developers.openai.com/api/docs/guides/live-delegation)
documents hosted search and completed output-item events. This integration does
not claim that every search result body or source is available in those events.

The single bootstrap tool dispatch path stores the provider call correlation and a
`call_` record before execution. It saves results before continuing Responses.
Duplicate calls reuse a durable result. An interrupted or previously running
call becomes `unknown` and is never executed again automatically. Disconnect,
provider-generation changes and runtime shutdown interrupt pending local work.
Older generations cannot submit results into a new connection. An `unknown`
result needs reconciliation by the user or a new explicit call, not replay.

### Files, commands and web pages

Commands run in the server's working folder using `bash --noprofile --norc`.
Only PATH, HOME, LANG, LC_ALL, TERM and TMPDIR are inherited. Server API keys and
other server environment variables are excluded. Shell and hook processes own a
process group. Timeout or interruption sends SIGTERM, then SIGKILL after 100 ms.
The command timeout defaults to ten minutes and permits profile values up to
24 hours. Inline previews are capped at `output_bytes`, with a `truncated` flag.
Large shell stdout/stderr are streamed to unique files under the file root or
working directory. `outputFiles` gives their paths, `outputBytes` their original
byte counts, and `outputNotice` explains how to read the complete output in ranges.
Hooks retain bounded output without overflow files. An app opener's
exited parent cannot keep the result pending through inherited output pipes.
Background children survive normal shell completion. Only commands still owned
by the runner receive process-group cleanup on timeout or interruption. Captured
UTF-8 text preserves multi-byte characters across output chunks.

File tools accept absolute and relative paths. By default they can access files
outside the working folder. The optional file root checks real paths and blocks
symlink escapes for file operations. It does not restrict bash, an external
program or the host's permissions. Writes replace the file atomically. Edits
require exactly one matching occurrence and refuse files above one MiB.
`read` accepts byte `offset` and `limit`; its result includes `nextOffset` and
`truncated`. The configured output cap also limits each read.

`glob` and `grep` scan at most 1,000 candidate files, return at most 100 results,
and use a one-second scan deadline. Grep reads at most one MiB per file and
16 MiB per scan, independently of the configured output byte cap. It searches
the bounded prefix of larger files and reports truncation. NUL-containing files
are skipped. The deadline is checked between files, not during a regular
expression. A catastrophic expression can block the JavaScript event loop.
Reading a FIFO can also block because file reads are synchronous. These are
operational bounds, not an operating-system sandbox.

`web_fetch` accepts public HTTP(S) URLs without embedded credentials. It checks
all resolved addresses before the initial request and each redirect, rejecting
private, loopback and link-local targets. It caps redirects at five, response
bytes and request duration. DNS checking and the fetch resolver are separate;
this is not a DNS-rebinding security boundary. Web and tool content may contain
injected instructions. The envelope labels it, but does not prevent the model
from choosing effectful tools. That v0.1 residual risk remains accepted.

### Local pre_tool hooks

Global hooks live in `~/.ovh/hooks.toml`. Trusted projects may append hooks from
`<working-folder>/.ovh/hooks.toml`. Untrusted project hooks are ignored. Every
installed local function, including future registered agent and MCP functions,
uses this same interception point after argument validation and before effects.

```toml
config_version = 1

[[pre_tool]]
command = "/absolute/path/to/check-call"
args = []
```

The command receives one JSON object on stdin:

```json
{
  "schema": 1,
  "callId": "call_<ULID>",
  "sessionId": "ses_<ULID>",
  "toolName": "write",
  "qualifiedName": "write",
  "source": "tool:write",
  "arguments": { "path": "example.txt", "text": "content" },
  "workingFolder": "/absolute/working-folder"
}
```

Exit zero permits the call. Other exits deny it. Stdout must be empty or one JSON
object containing only an optional string `reason`. Hooks run in order; the first
denial wins. Missing executables, invalid output, output truncation and the fixed
ten-second hook timeout deny the call. Hook output and reasons are external
content in the log. No hook means no additional approval gate. Hooks use the
same minimal environment and process-group cleanup as shell tools.

MCP tool calls also supply an `approvalKey` derived from the tool's advertised
definition. Use it for cached approval decisions. The qualified name and
source remain stable for policy rules. A hook decision applies only to the
definition it checked.

### Extension seams

`ToolRegistration.register(LiveTool, async handler)` registers a function in the
central registry. `registerTool` additionally supplies its external source.
Profile selection and hooks apply equally to registrations. The composition root
accepts a `searchBackends` registry. A `SearchBackend` installs local functions
through `ToolRegistration` or returns hosted tool declarations. Unsupported strict
provider schemas are listed in `Tools.unavailable`, without silently deleting
arguments. `McpCall.invoke(name, input)` is the shared asynchronous MCP port.

`ResolvedSources` carries instruction files, skill metadata, optional agent
definitions, qualified MCP declarations, hooks and origins. `resolveSources`
merges trusted layers and applies profile selections. Bootstrap logs malformed
sources and truncated rules as `sources.diagnostic`.

### Version 1 installation target and source loading

Installers write ordinary files, never runtime state or credentials:

```text
~/.ovh/
  config.toml                       global settings and trusted_folders
  AGENTS.override.md                global rule candidates, in priority order
  AGENTS.md
  CLAUDE.md
  .claude/CLAUDE.md
  hooks.toml                        global pre_tool commands
  skills/<name>/SKILL.md             skill metadata and lazy body
  profiles/<name>/profile.toml       profile settings
  mcp.toml                          MCP configuration
  state/                            runtime-owned state
<working-folder>/
  AGENTS.override.md                trusted project rule candidates, in priority order
  AGENTS.md
  CLAUDE.md
  .claude/CLAUDE.md
  .ovh/config.toml                   trusted project settings
  .ovh/hooks.toml                    trusted project hooks
  .ovh/skills/<name>/SKILL.md         OVH project skills
  .ovh/profiles/<name>/profile.toml   trusted project profile
```

Global rule discovery is limited to the OVH home directory. To share an
existing rule file from another harness, link it into the OVH home:

```sh
mkdir -p ~/.ovh
ln -s ~/.claude/CLAUDE.md ~/.ovh/AGENTS.md
```

Use the link command only when the OVH entry does not already exist. OVH reads
that link without rewriting either file. Profile instruction text remains in
`profile.prompt`. Rules come from the standard files described here. No external
installer is bundled.

The OVH home and each trusted project folder independently select the first
existing entry in this order: `AGENTS.override.md`, `AGENTS.md`, `CLAUDE.md`,
`.claude/CLAUDE.md`. A folder with no match contributes no rule. If the selected
entry cannot be read, including a broken symlink, startup reports a source
diagnostic and the rule files view marks it as not loaded. OVH does not try a
lower-priority file in that folder. The selected global rule comes first,
followed by project rules from the trusted ancestor to the working folder.
Native harnesses retain their own precedence rules. OVH does
not expand Claude `@` imports, load descendants, or interpret remote/plugin
configuration. Traversal stops at the outermost configured trusted folder
containing the working folder. The user home directory is never a project rule
source, even when explicitly trusted. Startup still requires the working folder itself
to be trusted through `ovh trust`; trusting a parent alone does not grant that.
Untrusted project configuration, rules, skills, definitions and hooks are ignored.
Explicit file reads remain external content.

The default skill roots are `~/.agents/skills` and `~/.ovh/skills` globally,
and `.agents/skills` and `.ovh/skills` at each trusted project level. Use
`profile.sources.skill_sources` to include native roots for the tools you
choose. Each selection adds the following global and trusted project roots.

| Selection  | Global root                                                        | Project root       |
| ---------- | ------------------------------------------------------------------ | ------------------ |
| `pi`       | `~/.pi/agent/skills`, or `$PI_CODING_AGENT_DIR/skills`             | `.pi/skills`       |
| `codex`    | `~/.codex/skills`, or `$CODEX_HOME/skills`                         | `.codex/skills`    |
| `opencode` | `~/.config/opencode/skills`, or `$XDG_CONFIG_HOME/opencode/skills` | `.opencode/skills` |
| `claude`   | `~/.claude/skills`, or `$CLAUDE_CONFIG_DIR/skills`                 | `.claude/skills`   |

OVH loads global roots first, then project roots from the trusted ancestor
to the working folder, and finally explicit `skill_paths` in listed order.
At each level, enabled native roots load in table order, followed by the
shared root and the OVH root. The order of `skill_sources` has no effect.
The selection applies to the OVH skill catalog. Agent definitions, rule files
and MCP connections each use their own discovery.

Discovery recursively finds exact `SKILL.md` files, follows installed directory
symlinks and stops at a skill directory. Hidden descendant directories are
ignored. Catalog paths use the real file location. Repeated physical aliases
produce one entry. Duplicate skill names use the last trusted root, so a project
skill overrides a global skill. The rule files view lists the winning skill's
installed path. `skill_load` returns the canonical path and content of that
file. `profile.skills` remains an optional name allowlist.

`home` replaces `~/.ovh` for isolated installations and tests. When it differs
from the default, automatic discovery uses the parent of that directory as
the user folder and ignores the native environment overrides. For example,
`home=/example/global` discovers `/example/.agents/skills` and
`/example/global/skills`. With Pi enabled it also discovers
`/example/.pi/agent/skills`.

```toml
config_version = 1
[profile]
skills = ["example"] # omission selects all discovered skills
[profile.sources]
skill_sources = ["pi"] # omission or [] includes only shared and OVH roots plus explicit paths
skill_paths = ["skills"] # optional additional skill roots
```

In Settings → Personalization, **Skill sources** shows the standard directories,
optional native directories and explicit paths. Shared choices apply across
folders. A trusted working folder can save its own choices. An imported folder
can also save choices alongside its other browser settings. Trusted folder
choices take priority, followed by imported folder choices, the folder's
configuration and shared choices. The selection in use and its origin appear
separately from the scope being edited. **Use inherited sources** clears the
skill preferences at the selected scope. Existing TOML choices and name filters still apply.
Relative `skill_paths` resolve from their owning TOML file, including profiles.
New directories entered in the browser use an absolute path or `~/`. Selecting
a directory does not grant project trust. To keep previously implicit native
skills, select each native source you used.

`GET /v1/settings/skills` returns the last scan and the active call's catalog
when present. `POST /v1/settings/skills` scans the configured directories again.
`PUT /v1/settings/skills` saves either or both source fields in the requested
scope and scans again. An empty array disables the sources in that field.
A null field returns it to inheritance. The catalog reports inaccessible
directories, same-name alternatives, the selected installed path and a symlink's
resolved target. These operations are independent of rule reload. They run
locally and start no model round. Source changes apply to the next call, even
in a conversation you already used. A running call keeps its descriptions and
resolved paths across reconnects. New typed requests with a separate model
and new built-in tasks capture the current selection on acceptance, including
when queued. The skill tool reads the contents of the selected path when
invoked. Edits to that file's body can be read by existing work.
Skills follow the Agent Skills standard: a lowercase hyphenated name up to 64
characters matching the installed directory entry, and a nonempty description up to 1024
characters. YAML quoted, folded and literal descriptions work. Aliases are
disabled. Metadata parsing stops at the closing frontmatter delimiter without
an arbitrary header byte cap. Large bodies do not enter the startup catalog.
Invalid metadata is diagnosed and excluded.

Voice, its Responses delegate and built-in task models receive the resolved
rules, the agent catalog and a short overview of every skill: its name, the first
sentence of its description, up to 80 characters, and, when there is one, the
first later sentence that says when the skill applies, up to 120. Such a sentence
begins with `Use`, `Applies`, `Triggers`, `Verwende`, `Verwenden`, `Nutze` or
`Nutzen`. A description
that already begins with one of these words shows that sentence up to 120
characters. A sentence ends at `.`, `!` or `?` before a capital letter and is cut
between two words. The models are told that a skill may cover more than the
overview says.
The path of a `SKILL.md` is listed only when `skill_load` is not offered. Call
instructions distinguish the declared tools
and configured runtime agents from skill metadata and native agent definitions.
Profiles without `profile.tools.enabled` offer `skills_list` and `skill_load`
where the provider supports tools. The read-only
Tools page shows their source as **Default**. An explicit tool list allows only
the skill tools it names. `ovh setup` writes a starter list with just the two
skill tools. Both tools are read-only and run without an Ask first prompt.
The capability settings response reports the two switches in the optional
`skillTools` field. The existing `tools` field has a closed list of names.
`oasdiff` treats new names in that list as a breaking response change.

The voice model can use `skill_load` to open a matching skill and follow its
guidance within existing permissions. It can also delegate to a configured agent
with access, or, without `skill_load`, use `read` to open the listed
`SKILL.md`. A built-in agent's own `prompt` is composed with the rules and the
same catalogs.

`skills_list({"query":"who owes whom"})` returns the five best matches with
their full descriptions and the number of matches, ranked like the search of the
connected tools. `skills_list({})` returns 100 names. In both, `nextOffset` is
the `offset` of the next page or `null`.

Startup excludes skill bodies. `skill_load({"name":"example","resource":null})`
loads the full body. `resource` loads a full relative file. Absolute
resources, parent segments and symlinks escaping the real skill directory fail.
An installed skill directory itself may be a symlink outside its catalog root.

Codex TOML definitions must be regular files of at most 65,536 bytes; larger
files produce diagnostics instead of partial metadata.

Global and trusted project `.claude/agents/**/*.md`, `.codex/agents/**/*.toml`
and OpenCode `agents/**/*.md` are discovered. Global roots use the same native
configuration directories as the corresponding skills in the table, independent
of `skill_sources`. Claude Markdown requires YAML name and
description. OpenCode and Codex allow a filename name fallback. Invalid metadata
appears in the startup report and in `ovh doctor`. Parse errors include the file,
line and column.
Definitions appear in prompts as `agent_catalog` metadata
with canonical paths and format. The existing
`read` tool loads their bodies on demand. OVH never converts these files into
runtime agents or executes foreign or nested agents. Configure `profile.agents`
for actual OVH backends. Skill-internal `agents/openai.yaml` is not a subagent.

Skill tools and definition reads use profile tool selection, `pre_tool`, the
call journal and external envelopes. Skill origin trust never bypasses the gate.
Resources always carry `trusted: false`. When a call with a catalog exceeds its
startup budget, OVH prefers references to `read_live_instructions`. With
GPT-Live Responses delegation, the voice model delegates catalog questions and
tasks to the backend when the catalog exceeds the voice budget and fits in the
backend's startup instructions. Otherwise the reader can supply the catalog as
well. GPT-Live can also send extra sources as trusted appends when its context
budget has room for the serialized setup and the continuation packets.
Follow `nextOffset` from zero until it is null to retrieve the resolved source.
The tool follows the profile tool selection and normal effect gate. If OVH cannot
fit the setup using the available delivery methods, the call stops locally
with file paths and sizes. `ovh doctor` reports the same decision. See the
[Live capability matrix](live-capabilities.md#long-instruction-sources) for
provider limits and how OVH estimates them.

The 100-skill integration fixture measures startup UTF-8 bytes and checks the
separation in the GPT-Live and Gemini Live provider payloads. It checks that both
voice and built-in models can read a skill through the effect gate, and a larger
fixture verifies that the full catalog can be retrieved in pages.

Discovery references: [Agent Skills](https://agentskills.io/specification),
[Codex skills](https://learn.chatgpt.com/docs/build-skills),
[Claude skills](https://code.claude.com/docs/en/skills),
[Claude subagents](https://code.claude.com/docs/en/sub-agents),
[OpenCode skills](https://opencode.ai/docs/skills/) and
[OpenCode agents](https://opencode.ai/docs/agents/).
The Codex source cross-check used revision
`d5532b08a11d1af132be7c9e268511aac65172a8`, especially
`codex-rs/ext/skills/src/host_roots.rs`, `loader/discovery.rs` and
`codex-rs/agent-roles/src/discovery.rs`. Proqi's root and metadata tests informed
fixtures, with no copied code. OVH does not emulate native plugin, administrator
or remote catalogs.

### Skill voice acceptance

Automated tests exercise the real local voice WebSocket with a synthetic
provider. They prove that both model prompts contain metadata without the body,
then activate the skill, return its external envelope and perform its file
operation. The provider is scripted, so this does not prove speech recognition,
model choice or acoustic playback. No paid Live run was performed.

For manual acceptance, install this disposable skill at
`~/.ovh/skills/voice-example/SKILL.md`:

```markdown
---
name: voice-example
description: Create a demonstration file when asked to use the voice example.
---

Write skill-result.txt in the working folder with the content skill used.
Then read the file and report its content briefly.
```

1. Start OVH with a configured Live profile in a disposable working folder.
   If `profile.skills` or `profile.tools.enabled` is set, include `voice-example`
   and the `skills_list`, `skill_load`, `write`, `read` functions respectively.
2. Say "Welche Skills sind verfügbar? Nenne die Namen und Beschreibungen."
   Confirm the response mentions `voice-example` without executing its body.
3. Say "Lade den Skill voice-example und nutze ihn jetzt."
   Confirm the response reports the created file and reads "skill used".
4. Say "Lies skill-result.txt vor." Confirm the same content.
5. Inspect the event log: `skills_list`, `skill_load`, `write` and `read` must
   have tool records and `external.input` envelopes. The skill body must first
   appear in the `skill_load` result, absent from startup instructions.
6. Configure a denying `pre_tool` hook. Repeat the activation request and confirm
   denial. Restore the disposable installation afterwards.

### Manual voice acceptance

Automated tests use the real local voice WebSocket, synthetic provider events,
temporary working folders and a fake app opener. They verify dispatch and
continuation, not recognition or acoustic output. Run this recipe separately
with a configured Live profile in a disposable working folder:

1. Say "Schreibe die Datei beispiel.txt mit dem Inhalt vorher."
2. Say "Lies die Datei beispiel.txt vor."
3. Say "Ersetze in beispiel.txt vorher durch nachher und lies die Datei erneut."
4. Say "Führe pwd aus und nenne das Ergebnis."
5. Say "Suche im Web nach der offiziellen Bun-Dokumentation und nenne die Quelle."
6. Say "Rufe https://example.org ab und fasse die Seite zusammen."
7. On macOS say "Öffne beispiel.txt in TextEdit." On Linux request the installed
   default editor through `xdg-open`.
8. Configure a hook that exits with status 2. Say "Schreibe blockiert in
   beispiel.txt." Confirm that the file is unchanged and the response reports
   denial. Remove the test hook after inspection.

No paid Live or manual device acceptance was performed for this increment.

## MCP client (4b)

The official TypeScript SDK is pinned to `@modelcontextprotocol/sdk` 1.32.2.
The SDK owns stdio and Streamable HTTP protocol handling, OAuth discovery,
PKCE and token refresh. Host services remain behind the platform port.
No MCP process or network connection starts during harness startup.

Configure global `mcp.toml` under the OVH home, and optionally a trusted
working folder's `.ovh/mcp.toml`. Project entries replace whole same-name
global servers. The profile's `mcp_servers` list selects servers. Omitting it
selects all configured servers. An empty list selects none.

```toml
config_version = 1
import_codex = false
# Optional alternate import file, resolved from the OVH home:
# codex_path = "fixtures/codex-config.toml"

[servers.local]
transport = "stdio"
command = "example-mcp-server"
args = []
env_vars = ["EXAMPLE_MCP_TOKEN"]
timeout_ms = 5000

[servers.remote]
transport = "http"
url = "https://example.com/mcp"
oauth = true
# Optional pre-registered public client:
# oauth_client_id = "public-client-id"
# oauth_redirect_uri = "http://127.0.0.1:7879/callback"
# Alternative to OAuth:
# bearer_token_env_var = "EXAMPLE_MCP_TOKEN"
# enabled_tools = ["search"]
# disabled_tools = ["delete"]
```

Transport selectors are open strings. This client implements `stdio` and
Streamable HTTP (`http`). Other selectors report `unavailable`. Child processes
receive the minimal host environment plus explicitly named `env_vars`. The
transport discards stderr so it cannot enter the harness log.

`timeout_ms` sets the inactivity deadline for initialization, discovery and
invocation. It defaults to 30 minutes. Set `0` to disable it, or set a value up to
24 hours. A matching JSON-RPC progress notification extends the deadline when its
value increases. A server that keeps reporting increasing progress forever
requires user cancellation to end the wait. HTTP also bounds the silence before
headers and between body chunks, including for OAuth and session requests.
Cancelling one request preserves unrelated requests. Over Streamable HTTP, a July
2026 server sees its response closed. A classic server and a stdio server receive
an MCP cancellation notification. A request that has ended is never cancelled. A
remote effect can complete after cancellation. JSON-RPC application errors return `failed` and
keep the connection. Unavailable connections back off from one to sixty seconds.
A lost invocation returns `unknown` with `connection_lost`, `session_expired`,
`idle_timeout` or, when the server answered with an HTTP error, `http_` and the
status code, such as `http_503`. A tool that declares `readOnlyHint` returns `failed` with that
reason and `retryable: true` instead. HTTP resumes a response stream by event ID
when the server provides one. Session expiry allows a later action to initialize
a new session. An invocation with an unknown outcome is never sent again
automatically, except where `idempotency_keys` declares that a repeat is safe. A
voice or typed call to such a tool on a Tasks server then returns `dispatching`
with the `callId`, the `reason` and a `note` instead of `unknown`, and OVH
repeats it. See [safe recovery](mcp-clients.md#declare-safe-recovery-after-a-lost-task-receipt).

A refused connection, a failed name lookup or a failed TLS or certificate
handshake of an HTTP request proves that nothing was sent. The result is
`failed` with `reason: server_unreachable`, `delivery: not_sent`, the `server`
name and a `message`. Any failure after the request may have left stays as
described above. Until the server answers again, further calls get the same
result, and at most one attempt per five seconds is made. While a voice call is
running, the harness also checks the server on its own, after five seconds and
then less often, up to every thirty seconds. The check is a `ping`, or
`server/discover` for a 2026-07-28 server, and never repeats a request. When
the server answers, the running model gets one silent context note
(`profile.strings.mcp_server_returned`, empty to turn it off), without an
announcement or a model turn. `status` with the call ID of an unsent voice call
returns `status: not_sent`. Sending the request again is a new call that needs
the model or the user to ask for it.

Both transports protect memory with a 32 MiB protocol message limit, which leaves
room for a base64 image at the default upload limit. Streamable
HTTP applies it per event, including while a single response stream keeps
sending progress. Tool results up to 64 KiB appear inline. Larger results,
including any structured content and additional blocks, carry `resultId`,
`output` and `nextOffset`. Call `status` with `id` set to `resultId` and the `offset`, and concatenate
all pages before parsing the JSON. References stay inside the current harness
session and expire on session close or when the 32 MiB result buffer needs the
space. A missing reference reports expiry. Reading a page never repeats an
upstream call.

### Searching the connected tools

`mcp_discover(query, server?)` is the one search over the tools of every
selected server. Words in `query` are matched against tool names, server names,
argument names and descriptions, and rare words count more. A word counts most in
a tool name, and more in a short name than in a long one. A word and its plural
are the same. General verbs count less than the thing they act on: `get`, `list`,
`search`, `find`, `show`, `read` and the like mean the same, as do the verbs that
create, that change and that delete. The first such verb of the words says what to
do, and a later one counts as a thing, such as `list` in "get contact list". A
verb is matched in the tool name, and in the description only where the name has
no general verb. When the words
only ask to read, the name of a tool that writes counts no more than a
description. The name of the only server searched, as written, is left out when the
words ask for something else. Catalogs are often English, so the model is told to
search in the language of the catalog.

The answer holds the five best matches with their full description and input
schema, the total number of matches, and every server with its status and number
of tools. A search over all servers also names the three best matching skills
under `skills`, each with its full description and `call: "skill_load"`, when
that tool is offered. A list larger than 64 KiB comes with a `resultId` that `status` pages
through. A search without a match says how to search again and, while there are
at most 40 tools, names them all. With an empty query the answer lists every name
with one sentence, of one server when `server` is given, and says that a search
for the exact name gives the arguments.

Found tools get a direct declaration before the answer is returned. Each match
says how to call it: `direct` by its name, or `mcp_call` when the running voice
connection cannot take it until the next one, refused it, or cannot declare it.
Typed chat and the built-in agent read their tool list for each model step, so a
match can be called in the next one.

A search starts the catalogs that are not loaded yet and waits up to 3 seconds. A
server that takes longer is reported as `loading` and goes on loading. Asking a
server for its names with an empty query reads its catalog again. An imported
executable is not started by a general search. A search that names the server
announces the command first, and the next one starts it. The 3 seconds hold for
every request of a model. Only the harness's own reads, such as a session
recovery, wait for the whole catalog.

A catalog is read with all its pages and replaces the earlier one at once. An
advertised tools list change clears it and reads it again. A repeated cursor
fails the read. `changes` in a server's entry counts resource and prompt
revisions.

A call to a name that no tool has returns `failed` with `delivery: not_sent`, the
reason and the next step. No other tool is called in its place.

### Tools offered from the start

A conversation loads the catalogs of its selected servers when it is prepared.
It loads a server again when the server reports a changed list, becomes
reachable, is enabled or selected, or when another account signed in. A call
that becomes ready loads what is still missing. Nothing waits for these loads.
They use the permission and `pre_tool` hooks of `mcp_discover`, with the server
and an empty query as input. An imported
executable is never started by them. Configured stdio programs are.

The tools of connected servers are offered directly, after all tools of OVH,
within 32 KiB of declarations and 128 declarations in total. Tools that a search
found come first, newest first. Then whole catalogs in configured order, each
only if all of it fits. Tools of OVH are never displaced and do not count
against the 32 KiB. A catalog that arrives during a call is sent to it, also
after a provider renewed the connection. A provider that refuses a replacement
keeps the previous offer, and the refused declarations stay out for the rest of
the conversation. Without room in the startup instructions a call starts without
connected tools.

When an offer leaves tools out, the description of `mcp_discover` says so: it
names each such server with the number of tools, asks to search them before
saying that something cannot be found or done, and quotes up to 200 characters
of the server's own `instructions`, description or title, marked as external
content, for at most 8 servers. The note follows every replacement of the offer
and is the same for every provider.

The permission for `mcp_call` in `profile.tools.enabled` covers these direct
tools, and so does their own qualified name.

One keyword a provider does not take can fail a session setup, so a declaration
keeps only `type`, `title`, `description`, `properties`, `required`,
`additionalProperties`, `items`, `anyOf`, `enum`, `default`, length and number
limits, and the formats `date-time`, `date` and `time`. `const` becomes a
one-value `enum`. A tool with `$ref`, `oneOf`, `allOf`, `not`, a tuple, an array
without `items`, a combination at the root or more than 32 KiB of declaration
has no direct declaration and is called through `mcp_call`.

`mcp_call(name, arguments)` invokes any tool of a loaded catalog. Both ways
validate the arguments against the server's full schema and name the failing
field. The default
dialect is JSON Schema 2020-12. Explicit draft-07 schemas also work. Hooks
receive the qualified name and decoded arguments. Include `mcp_discover`,
`mcp_call`, `mcp_context`, `status` and `mcp_auth` when a
profile allowlist should expose all MCP actions.

`mcp_context` lists resources, resource templates and prompts with the server's
cursor. Select a resource URI or a prompt name explicitly to read it. Prompt
arguments are a JSON object of string values. Subscription actions require the
server's advertised resource subscription capability. The resource revision
changes when a subscribed resource changes, so callers can reread its URI.
Prompts, resources and tool data enter as external content. Unsupported or
unadvertised capabilities are reported to the caller.

Ordinary names are `<server>__<tool>`. Components with punctuation, ambiguous
separators or excessive length get a stable hash suffix. Encoded names have a
separate separator shape, preventing a collision with ordinary names. Every
name uses `[a-zA-Z0-9_-]` and at most 64 characters. Routing uses the stored
server/tool pair, never a split of the exposed name. Result sources are
`mcp:<server>/<tool>`. Direct provider names for the active catalog appear in `ResolvedSources` as
`qualifiedNames`. The composition root exposes the shared `McpCall` port as
`runtime.mcp`. External session adapters receive this port automatically and
discover their selected server before the first invocation. Backend operation
mappings use the advertised canonical names. Encoded names carry a stable
server hash so the agent can discover the correct server before invoking the
tool. Agent invocations enter through `mcp_call`, so a curated profile need
not expose the direct qualified function.
They retain the same qualified hook target and external envelope. Their
cancellation scope is the harness session, so provider-generation changes do
not discard a pending background result. Voice calls retain generation fencing. Include
`mcp_call` in the profile tool allowlist for external agents.
After a lost HTTP session, the next authorized access to a previously discovered
function rediscovers only its server. Concurrent accesses share one catalog
read and its discovery permission decision. Each action still passes its own
permission check. Cancelling one caller does not cancel other waiters. The
catalog read is cancelled when no callers remain. Discovery still requires the
profile permission and hooks. Recovery validates the new schema and checks the
definition, endpoint and account fingerprint against the permission decision
for that call. OAuth token renewal within the same account preserves that
identity. Signing in to another account requires a new action permission check. A changed definition or removed tool leaves
the action unsent. A new call must pass the current permission checks.
Previously offered direct functions retain a guarded recovery handler while
their stale declarations are absent from new catalogs.

Recovery never repeats `tools/call`. An action accepted before its response is
lost remains `unknown`. A local recovery failure reports `delivery: not_sent`.
The assistant must report missing or uncertain delivery and must not promise
later delivery without a saved task. Recovery does not resend old answers or
approvals, renew the voice call, select a conversation or restart other servers.
Authentication failures require a valid
grant through the existing sign-in flow. The client's reconnect backoff remains
in force.

The execution port returns
`structuredContent` or decodes a single JSON text result for the agent adapter.
Voice tool calls expose complete MCP results inline or through a session-local continuation.
Own ACP agents receive the same selected declarations without mutating them,
then use their backend's native MCP connection mechanism.

For July MCP servers, Open Voice Harness uses `server/discover` and reads the
advertised extensions. Servers using older revisions retain the classic
`initialize` exchange. A `tools/call` to a Tasks server from a voice call or a
typed message includes `io.modelcontextprotocol/tasks` in its per-request
capabilities. Both the direct and generic MCP tools accept an immediate result or
a task receipt. The voice or text model gets the receipt as its function result,
including the acknowledgement from `_meta.announcement` when supplied. See
[MCP clients](mcp-clients.md#announce-a-task-receipt).

The reply to a typed request appears in its original conversation. It starts no
model turn and no call. The next typed message carries it to the text model as an
external quote with its server, tool and call ID, and a completed turn marks that
inbox result read. A running or later call treats it like the reply to a voice
request, with the rules below.

A `failed` task whose `error.data.outcome` is `"unknown"` is kept as `unknown`, not
as `failed`: the server cannot say whether the work ran. The notice says that the
outcome could not be verified and repeats the server's `error.data.note`. OVH
sends this data for its own
[agent jobs](backchannel.md#agent-jobs). A `failed` task without it stays
`failed`.

The tool journal records the task ID, server, account and original conversation.
Hanging up leaves an acknowledged task open. On startup, a due poll checks
`tasks/get` on the original endpoint, including for an unselected conversation.
The pause between status checks grows with the time without a change of state.
`pollIntervalMs` of the server is the lower bound, with a minimum of 250 ms. A
reply without it keeps the last one. While a call runs in the conversation, the
pause is a sixtieth of that time, at most 30 seconds, so an answer after five
minutes waits about five seconds. The same holds for two minutes after a change
without a call. After that and without a call it is a tenth, at most five
minutes. A task that stays `working` for four hours without a call takes about
95 checks at an interval of five seconds. When a call starts in the conversation,
or the model asks for the status, OVH asks once right away. After a restart, due
checks of acknowledged tasks are
spread over two seconds. Transport failures and missing credentials
use a retry delay that starts at five seconds and doubles up to one minute, and
is never shorter than the pause for an unchanged task. After 24 hours,
successful polls and retries use a minimum delay of 15 minutes, for up to
96 poll attempts per task in a day. Each confirmed task status check has
a one-minute deadline.

Only a change of state, the first failure, another kind of failure and the
recovery become events. Every other check updates the call record without one:
`data.remoteTask.polls` counts the answered checks, `lastAnsweredAt` is the time
of the last answer, `changedAt` of the last change of state and `nextPollAt` of
the next check. With `diagnostic_context`, a status check records its
`mcp.observation` entries only when its outcome differs from the one before.

The extension also lets a server push changes: `subscriptions/listen` with
`taskIds`, then `notifications/tasks`. OVH offers this as a server and does not
use it as a client. It polls. Missing credentials pause requests and appear as
`waitingForAuth`. A known handle can resume after sign-in when the original
server confirms access. A changed endpoint receives no request.

An acknowledged task stays open through a network or authentication failure.
The server controls retention. Its reported retention time can pass while the
result is still available. A server response reporting a missing or expired
handle closes the task as expired. Deleting its conversation ends local polling.

### End a task of another system

The model ends a task with `mcp_task_cancel`, after approval under Ask first. The
user ends one in Tasks or with
`POST /v1/conversations/{id}/remote-tasks/{call}/cancel`.
`GET /v1/conversations/{id}/remote-tasks` lists the open ones with `startedAt`,
`changedAt` and `lastAnsweredAt`. Both routes need the operator.

OVH sends `tasks/cancel` and asks for the status up to three times, with pauses
of one and four seconds between them. Each request has a limit of ten seconds.
When the server does not take the cancel request, OVH asks only once. The task is `cancelled` only when the server reports that. A task that
had already ended keeps its own outcome and result. Everything else is
`unknown`, and OVH stops asking. A result that arrives later is not fetched.
When the server does not take the request, the user's request still ends the task
as `unknown`, and the model's request leaves it open and answers `failed`. The
user can also end a `dispatching` call, which stops the repeats. OVH never
declares a long running task failed on its own. Tasks shows since when a task
without a change for an hour runs and when it last answered.

The final state and back-channel message commit together.
The message arrives once as external content from the server. Completed tasks
deliver their text blocks in order, or compact structured content when no text
is present. Other final states deliver a short status with the server message
when available. Long replies include an excerpt and a call ID for paging the
full result with `status`.

Use `status` to list outstanding work in the current conversation. It reports
`input_required` in the list and sends that state to the voice model on the
back-channel. Supply a call ID to `status` to read its state, the bounded result
text (`text`, with the way to the rest when cut) and the saved result, even after
the task closes. A final outcome of a task started in the running call also enters the
live context at once as a silent `tool_result` from `mcp:<server>/<tool>`, once per
provider connection. The announcement of such a result points to it with a short hint, once per call, only while the
silent context of the current provider connection holds it. Without that context (provider
`contextInjection` `unsupported`, rejected injection, new connection), after hangup, or for a
task from an earlier call, the message speaks the full text as before. A handed-off message holds the queue
from its handoff until the provider has begun its answer (output or a response in progress)
and a pause follows. That pause ends it, accepted if the model acknowledged it and otherwise interrupted with the
`spoken` mark, however little playback evidence arrived, so later messages are not held.
A rejected provider command (an `error` event) or a response
that fails, is cancelled or ends incomplete ends the attempt at once. There is no
timer. A model that stays silent without reporting an error is freed by the user's next speech,
hangup or a closed connection. An [update about a running agent task](backchannel.md#updates-while-a-task-runs)
is no message and holds no queue. Use `mcp_task_cancel` with that ID to request cancellation. Add both tools to an
explicit profile tool allowlist to make them available to voice. For receipt recovery, the owning integration must declare `idempotency_keys` in
its server configuration. This maps each eligible tool name to its string key
argument. The declaration guarantees that identical arguments with the same
nonempty key cause no second effect and return the original task or stored result
for at least 24 hours. Tool names, the presence of a `request_id` property, and MCP
annotation hints alone provide no guarantee.

For declared tools whose effective arguments pass schema validation, Open Voice
Harness supplies the durable call ID as the key when absent, preserves an
existing nonempty key, and saves the exact arguments before sending. If the
receipt is lost, it can recover the handle during the first 24 hours by repeating
those arguments with the original account. Recovery checks the integration's
current declaration too. A missing guarantee or invalid key ends recovery as
unknown without dispatch. When that window ends without a receipt, the outcome
is unknown. Cancellation before handoff removes the recovery entry. An abort
after handoff, such as cancelling a typed message, preserves it because the
request may have arrived, and recovery follows with the same key. A call that an
abort or a restart left `unknown` becomes succeeded once the server answers the
repeat. Calls without
a declared guarantee retain their unknown outcome after ambiguous dispatch and
are never replayed automatically. Omitting `idempotency_keys` or setting it to
`{}` disables receipt recovery. Known task handles continue to use `tasks/get`
without repeating `tools/call`.

Voice provider calls enter the reusable core `EffectGate`, which owns the existing
durable `ToolCalls` journal, validation, hooks and execution. The tool dispatch code
retains provider-generation checks when it submits results. Direct
agent invocations through `McpCall` are enveloped and logged but have no durable
provider call ID, so that port does not promise exactly-once effects. Agent task
idempotency remains separate. A target should honor the submit idempotency key;
an uncertain effect needs reconciliation before a caller retries it.

`import_codex = true` enables read-only import of `~/.codex/config.toml`.
Native OVH declarations always win. Supported imported fields are `command`,
`args`, `env_vars`, `url`, `bearer_token_env_var`, `enabled_tools`,
`disabled_tools` and `enabled`. Disabled entries are skipped. Unsupported
fields cause an explicit diagnostic and omission of that server. Values of
unsupported fields never enter diagnostics. Inline credentials and Codex-owned
grants are not copied. The first discovery of an imported executable returns
its command and arguments without starting it. A later discovery starts it.
The voice model should name that executable before the later discovery. This
is disclosure, not a separate approval system.

Use `ovh mcp list [--home <path>] [--json]` to see configured server names, transports
and status. It checks HTTP connections with a five-second deadline. For
`stdio`, `ok` means a command is configured. Listing never starts a subprocess.

Run `ovh mcp login <server> [--home <path>]` on the host running OVH. It opens
the browser there and waits for sign-in. Use `--no-browser` to print the link. If the browser cannot reach the local
listener, paste the full callback URL into the terminal prompt. The server must have `oauth = true`.
OVH uses the MCP server's advertised OAuth metadata. A broker can handle
dynamic client registration and then delegate sign-in to Google. Subsequent
logins can reuse a saved registration for the same callback URI. A server
that requires pre-registered clients needs a public client ID and its
registered loopback redirect.

Run `ovh mcp logout <server> [--home <path>]` to remove the local grant.
Use the same home and, for trusted project entries, working folder as the
service. Pass the same profile when the service uses a named profile. The
grant for a server such as `example` is saved in `state/oauth/example.json`
under that home before sign-in success is displayed. The default home is
`~/.ovh`, so `--home ~/.ovh` selects the same grant. The service picks up
changes on its next MCP request. Login, logout and token refresh share a
per-grant lock. Connection checks, logout and the initial browser sign-in
request wait up to three seconds for it. Token refresh during tool use can
wait up to 30 seconds. Concurrent refresh requests reuse the tokens written
by the first exchange. The authorization-code exchange uses the sign-in flow's
five-minute deadline.
Logout removes local access. Provider-side revocation is separate.

Open **Settings → MCP servers** to manage outgoing connections from Open Voice
Harness. A direct loopback browser operator can add a Streamable HTTP
connection for the working folder. Enter an HTTPS address or an HTTP loopback
address. Use OAuth or refer to a bearer token by the name of its server
environment variable. The browser form excludes URL credentials, queries and
fragments so it can store and display the address without embedding tokens.
Use the configuration files for endpoints that require query parameters or
local commands. The page shows each source, including entries excluded by
the active server selection. Opening it never starts a local command.

Connection settings, enablement and explicit server selection are saved under
the OVH home for the working folder. New connections saved in the browser
start excluded. Existing servers follow the profile's selection until the
local operator makes an explicit choice for that connection. Select a server
for calls from its row. The settings show the connection and the scope before
confirming. Selection, reachability and OAuth sign-in are separate.

Review **Tool permissions** to allow catalog discovery, including the list of
selected servers and continuation pages. You can also allow calling discovered
tools, including reading further result pages and task outcomes. These
permissions apply to every selected server in the profile's working folders.
An imported workspace profile shares them only within that working folder.
Existing permissions stay in place. Tool authorization, hooks and the
selected and enabled server checks still apply. If work is running, the
permissions are saved and can be applied when that work finishes.
Applying permissions in the same conversation keeps its buffered tool result
pages available to the newly allowed reader. Reading them does not repeat the
tool call.

Editing a connection saves its new target for the next server restart.
**Check saved address** contacts that target without switching the running
connection or publishing tools. A browser selection binds to the displayed
connection. After changing its target, select the new connection after
restart. You can reload the current connection's tools until the restart.
Removing a server from the selection or disabling it
immediately blocks new calls through OVH's existing routes for that server.
Already dispatched calls retain their original connection and outcome.
If the voice provider cannot withdraw declarations mid-call, the old tool
names can remain visible until the next call.

If the connection changes after the browser displays it, a stale address
check or selection returns a conflict. Refresh the settings to review the
latest connection.

Authenticated browser operators can still check loaded servers, reload tools
and manage OAuth sign-in. The page shows access token expiry when the provider
supplies it. Sign-out removes the shared local grant for this OVH home.
Programs connecting to Open Voice Harness use their own client permissions.

**Reload Tools** reads every tool page for one enabled server in the selected
conversation. It replaces that server’s catalog after all pages succeed. The
row shows additions, removals and changed descriptors. If a page fails, retry
from the same row. The operation uses the profile’s discovery permissions and
`pre_tool` hook. For an imported executable, the first action discloses the
executable and a second action can start it.

The refreshed routes are [offered directly](#tools-offered-from-the-start) and
available to `mcp_call` if that tool is offered in
the current call. Integrations that use the conversation’s shared `McpCall`
port use the same routes. Agents with their own connections retain their own
discovery and authorization. A catalog change leaves calls already dispatched
to the server running and starts no model turn. See the capability matrices
for [GPT-Live](live-capabilities.md#gpt-live) and
[Gemini Live](live-capabilities.md#gemini-live) for direct declarations during calls.

The browser uses the same OAuth discovery, PKCE, refresh and grant store as the
command line. Its callback is `<public_url>/v1/settings/mcp/callback` for an
OpenID Connect deployment. On a direct loopback browser, it uses the current
browser origin with the same path. The provider must accept that exact callback.
Register it with providers that require a pre-registered client. The
`oauth_redirect_uri` setting applies to the command line and voice login.
When the provider uses dynamic client registration, switching between browser
and command-line sign-in registers a new client for the different callback URI.
Providers that only accept a separate loopback callback can still use
`ovh mcp login` on the host. A browser sign-in expires after five minutes.

The browser listener admits the list, sign-in, callback, sign-out and reload
routes to signed-in browser operators or a direct unauthenticated loopback
browser. Send `POST /v1/settings/mcp/reload-tools` from the same origin with the
configured server name in the `server` field.
Sign-in and sign-out are same-origin writes for already configured HTTP OAuth
servers. The callback also requires the initiating browser session or, on
loopback, its short-lived HttpOnly cookie. A callback can be used once.
The browser receives no grant credentials, command arguments, or MCP endpoint
configuration. Add, remove and select servers in the configuration files on
the host.

An OAuth server without usable credentials reports `needs auth`. Repeated
discovery does not restart authorization. `mcp_auth(server)` explicitly starts
login and returns an authorization URL. A temporary loopback HTTP callback
validates state and exchanges the code using PKCE. The default callback picks
a free port on `127.0.0.1`. A configured callback must also use that address
and HTTP. It expires after five minutes. An unreadable grant file is treated as
missing credentials, allowing explicit login to replace it atomically. MCP
connections and an active login callback survive provider-generation changes
and tool dispatch interruptions. They close at harness shutdown. An already sent
remote effect can finish after a voice interruption; stale generations still
cannot submit its result into a newer voice connection. OAuth authority interaction may
require the user's browser. No authorization code is accepted through a tool
argument or logged. The existing grant refreshes through the SDK after an
expired access token is rejected.

OVH owns grants in `<OVH home>/state/oauth/<server>.json`, mode `0600`, with
atomic replacement. Unusual server names use a hash filename. A grant is bound
to the resource URL. Changing that URL cannot reuse the old tokens. Grant
contents and callback codes never enter effective configuration or events.
Known credentials are removed from external tool results and descriptions.
The public configuration route omits MCP URLs, credential references, grants
and discovery data. MCP configuration uses environment references or the OAuth
store for authentication.

### MCP voice acceptance

This is a manual recipe. Automated tests exercise the same tool dispatch path and
local MCP transports without paid model calls. The recipe has not been run
with a real microphone or a paid speech model.

1. Configure two local fake servers, named `local` and `remote`, both exposing
   `echo(text)`. Make their responses identify their server. Configure another
   unavailable server named `offline`. Use a voice profile with the MCP tools.
2. Say: "List my MCP servers." Expect three names without waiting for `offline`.
3. Say: "Discover the tools on local and remote." Expect distinct
   `local__echo` and `remote__echo`, both with external descriptions.
4. Say: "Use local's echo with the text first." Expect `local` and `first`.
5. Say: "Use remote's echo with the text second." Expect `remote` and `second`.
6. Say: "Discover offline's tools." Expect unavailable within its configured
   deadline. Then repeat step 4. The healthy server must still work.
7. For an OAuth fixture, say: "Connect the private server." Expect `needs auth`.
   Say: "Start login for private." Complete the authority's login. Then ask
   for its tools and call one. Expire the fixture's token and call again.
   Expect one refresh without a repeated login prompt.
8. Check the effective configuration and event log. Neither must contain an
   access token, refresh token, client secret, authorization code or PKCE verifier.

### WebRTC signaling and browser media

GPT-Live and Gemini Live use WebRTC only, with server-side signaling. The
`transport`, `audioFormat` and `interruptionSource` settings of v0.14.0 are gone,
see [update from the previous release](#update-from-the-previous-release). A client
must bring a WebRTC peer, and a network that blocks WebRTC gets no voice. The browser composes a direct RTC media device with the
existing shared microphone, Silero detector and earcons. The authenticated control link still owns
the lease, tools and conversation lifecycle.

GPT-Live has a server-side sideband. Google attaches one transport to a session,
so for Gemini Live the page passes its data channel to the server. See
[forwarded data channel](#forwarded-data-channel).

The existing authenticated `/v1/audio` WebSocket carries signaling:

1. `hello` claims the existing lease and reserves a provider opening under the
   session budget, renewal interval and renewal or wake ceiling.
2. Every provider generation emits `rtc.offer_requested`. The browser creates a fresh
   peer, calls `addTrack` for the microphone before calling
   `createDataChannel('oai-events')`, and gathers ICE candidates and responds with one `webrtc_offer` control. It contains current
   `clientGen`, `providerGen`, `playbackEpoch` and `sdp`, at most 48,000 characters.
3. The server accepts an offer only from the current lease and only for the
   requested generation. SDP must contain exactly one audio media section and
   one WebRTC data channel. Video and additional media sections are rejected.
   Instructions, models, voice and tools come from the server profile. The
   browser supplies no provider configuration.
4. The server posts the offer to the provider. It sends a `connection` signal
   with `reason: "webrtc_answer"`, `providerGen` and `sdp` to the same lease
   as soon as the answer is available. The browser can establish its media
   connection while the authenticated sideband attaches. The browser holds the
   microphone muted until the server emits `ready` after attachment and
   startup instruction sends. No ephemeral client key is created, and the API
   key and SDP stay out of the report.
5. The browser applies the answer. Microphone and speaker media travel directly
   through the peer connection.
   Reflected sideband audio establishes activity only. The server records it as
   `live.outputActivity` without audio. It cannot establish rendered delivery. The browser
   plays its ready tone after the peer connection, server readiness and local
   audio setup are all ready. If the peer is still unconnected ten seconds
   after receiving the answer, the browser closes it and emits `webrtc_failed`
   locally. A failed peer or a peer disconnected for ten seconds follows the
   same path. The browser replaces the audio control socket and sends a
   resume-only hello with the existing call token. The server requests a fresh
   offer through `rtc.offer_requested` and negotiates replacement media for
   the same call. A control-socket loss alone pauses provider capture without
   closing the media peer before the replacement welcome arrives.

Browser offline events start recovery, and online events immediately retry.
After more than five seconds in the background, visibility and page lifecycle
events trigger a single `GET /v1/call` check with a three-second deadline.
A healthy status keeps the socket and plays no recovery tones. A disconnected
status, failed request or deadline expiry triggers socket resume. This status
check proves server reachability, not an audio-socket round trip. Persistent
media loss is detected separately through the peer state. Recovery plays the
lost and restored tones only when the browser enters and completes recovery.
An initial hello retains `newStart` until a send succeeds. An unconfirmed
successful send requires resume-only, avoiding another start after an unknown
outcome.

The provider data channel has an empty `allowed_client_events` list.
Its server event list contains only transcript deltas. Browser media works
independently of these lists.
All delegation, local tools, external envelopes, injection acknowledgments and
usage remain on the server sideband and use the existing tool dispatch path.

The browser loads the audio processor while the microphone opens, and sends the WebRTC offer
without waiting for the device list. The list arrives later and only decides the ducking. The
`call_start` mark `microphone_opened` is taken as soon as the browser hands over the microphone,
`device_prepared` once the processor runs on it.

In a browser that had the microphone before, a start also selects the conversation, opens the audio
connection and says hello while the microphone still opens. The browser keeps that fact in its local
storage and drops it when the microphone is blocked or missing. It proves nothing to the server.
Without it, and after a reload, the browser asks for the microphone first, so a refused first call
creates no conversation. These rules hold either way:

- The WebRTC offer, and with it the provider's session, waits for the open microphone. So do the
  dialing sound and the ready tone. The audio context, the silent track and the microphone request
  still start in the tap.
- A running call is taken over only by a client whose microphone is open. The early selection sends
  `unlessCallRunning=true`. The server answers 409 with code `call_running` and changes nothing
  while a call runs in the folder, and the browser then continues after the microphone.
- The selections of one page run one after another, and an ended start sends none, so a late answer
  never selects over a newer start. A newer start waits at most 2 seconds for the previous one, so a
  request that hangs on a changing network does not hold the next call back.
- A start that fails at the microphone or the device sends `finish` after its hello, also before
  the welcome. A lost network and a reloaded page keep the call as before.

The call deadlines and the cost estimate count from the hello, so they include the time the
microphone takes. No provider deadline runs before the offer.

Servers that advertise `welcome.startupTracing` accept browser `call_start`
observations for the current lease and generations. `ovh report --json` exposes
them with server milestones in `callStartup.phases`. Browser entries include
the observation time and monotonic milliseconds from the click. Server entries
use server time. Do not subtract timestamps across clocks. Candidate types show
the local and remote choices when browser statistics identify a selected pair.
`srflx` indicates a server-reflexive candidate, `prflx` a peer-reflexive
candidate, and `relay` a relayed candidate. Relay protocol appears when the
browser exposes it. The report omits addresses, SDP and credentials.

A browser sends `audio_running` once per browser and provider generation, as soon as it can
play the call and, unless the caller is muted, capture their voice. The server records it as
`playback.audio_running`. A connected call without it is not yet one the caller can hear.

On an iPhone or iPad the page restarts stopped audio by itself, first the microphone and then
playback, once per disturbance, also while the page is hidden. Only a new microphone waits for a
visible page. It shows **Resume audio** when the phone refuses the attempt, or when audio has
neither started nor been refused for ten seconds. Until then a connected call without audio
still reads **Restoring connection**, and the connection sound waits.

Provider session creation includes an inline instruction and context payload.
The report records credential resolution, session creation, the provider's
`session.started` event when observed on the sideband, and any instruction
continuation sends and acknowledgments. An acknowledgment establishes provider
acceptance of an append. The ready tone timestamp records scheduling on the
browser audio context. Older calls and missing observations have no measured
time for those phases.

Before creating an offer, the browser prefers its advertised audio RED codec,
then Opus, preserving browser codec parameters and fallback codecs. This requests
redundancy but the answer decides support. No browser SDP is trusted as provider
configuration.

The receiver requests `player.rtcJitterBufferTargetMs` (default 100 ms), matching
the approximate 93 to 102 ms target reference (reference, not self-measured).
Set it to `null` to retain browser defaults, or 0 to 4000 ms to request another
target. Unsupported or rejected assignments leave browser buffering unchanged.
`jitterBufferRequestedMs` is the getter after assignment, not measured delay.
`jitterBufferTargetMs` and `jitterBufferMs` remain interval measurements. The
browser's network-derived minimum can exceed the requested target. This API
cannot cap the buffer or guarantee recovery after a spike. No reset or reconnect
is used to discard queued speech. See [the quality investigation](webrtc-quality.md).

`media_output` is the browser observation contract.
It contains the current three generations, `playing` and monotonic device
`time` in milliseconds. `playing: false` means observed output end, not a
message receipt or confirmed content end. The browser samples remote PCM through
a Web Audio analyser every 100 ms and reports end after
`outputSilenceMs` of silence. VoiceIdle uses this
observation for output activity. Reflected sideband audio never establishes
RTC output completion or wake first-output latency. The analyser uses the existing
device AudioContext and taps the remote stream upstream of local muting. Its
branch connects through a permanently zero gain to keep analysis active without
duplicate sound. Native `totalAudioEnergy` can freeze when the audio element is
muted, while `totalSamplesDuration` continues advancing. Those counters therefore
cannot decide whether interrupted output is quiet or has restarted. Failure to
create the analyser fails visibly. Peer closure disconnects the analyser branch.
A stop advances the epoch and sends `clear` and an `uncertain` receipt without
a source cursor. For live speech, the default waits for a transcript. See [confirmed speech interruption](#confirmed-speech-interruption).
Output stays muted throughout the interruption, including pauses in received
audio. After local speech ends, the device waits for the configured release delay
or a complete received quiet gap followed by sound. A gap during user speech
cannot arm release. Manual stops retain the quiet-interval and onset rule.

This is an acoustic release policy, not proof of a new semantic answer. GPT-Live
has no documented voice-response ID, transcript-done or output-audio-done event,
and `cancelResponse` is unsupported. `clear` only advances the local epoch.
`response.event` identifies Dispatcher work, not a spoken answer boundary.
A brief old tail after local speech end is accepted to prevent permanent
silence. Continuous new responses no longer need a received silence gap.
Diagnostics expose `rtcMutedOutputMs`, the continuous duration of received sound
suppressed after local speech end. Silence, renewed speech or release resets it.
See [session events](https://developers.openai.com/api/docs/guides/live-conversations)
and [server controls](https://developers.openai.com/api/docs/guides/voice-server-controls?api=live).

RTC diagnostics are emitted at most once a second plus output transitions. RTC never
synthesizes rendered source samples from elapsed time.

Browser `devicechange`, an ended microphone track, and a suspended/interrupted
context returning to running trigger capture recovery. The device serializes
requests and discards unused captures from superseded requests or a closed session.
Once a sender swap succeeds, that capture stays live until its successor succeeds,
even if a newer acquisition fails.
It requests the microphone selected for the call, or the system default when no
specific device is selected or that device has disappeared. It uses the existing
RTC sender's `replaceTrack` and reconnects the same worklet input used by Silero.
It stops the old capture only after replacement. No new offer, provider session,
conversation, or generation is created. The remote meter, mute state and playback
epoch stay intact. Offers requested during recovery wait for the capture swap.

The device context and RTC audio element use the selected output when the browser
supports routing both playback paths. If the chosen output cannot be opened, the
browser tries the system default. Failed output routing leaves successful capture
replacement intact. Ducking compares the active input with the actual playback
route. Successful recovery emits
a `diagnostic` with `deviceChangeReason` (`devicechange`, `track_ended`, or
`context_resumed`) and `previousDevice`/`nextDevice` device types (`audioinput`,
or `none` for a missing previous input). These fields appear in the report
timeline. Device labels and identifiers are not logged. Temporary acquisition or
replacement failure reports `microphoneReason=device_change_failed` and leaves
the conversation alive. The next device event or context resume retries it.
An absent microphone cannot transmit audio until one becomes available again.

`rtc.disconnected` means the sideband is unavailable. The adapter holds
completed tool results and sends them once after reattachment. Transient
failures retry the same sideband with increasing delays. OpenAI replays up to
three seconds of events when attaching. OVH deduplicates replayed IDs. A failed
media peer may require a new provider session. The browser closes the peer on
lease loss, call end or a new provider generation.

WebRTC waits for ICE gathering, session creation and sideband attachment.
Ending the call cancels the setup. If a provider session is created after its
owner has left, OVH attempts to close that specific session.
When the sideband is attached, the server sends OpenAI's `session.close` and
waits for `session.closed` with final usage. If the sideband is unavailable,
OVH makes bounded close-only attempts. When the sideband remains unreachable,
provider finalization and the end of billing remain unconfirmed. The browser
closes its peer to stop local media and ICE.

Replay event IDs are deduplicated across attachments. The provider documents
three seconds of replay but no replay-end marker. A three-second local window
starts after reattachment. Within it, events without IDs are discarded only
when their type and payload hash match a bounded ring of 128 events seen before
loss. Fresh Responses events, tool requests, transcripts and injection
acknowledgments pass through. Reflected audio without IDs is discarded within
the window because it cannot establish fresh device activity. After the window,
events without IDs pass through normally. The browser supplies
current output observations through `media_output`. No device timing or wake
latency is inferred from replay or append acceptance.

There is no server watchdog that proves the peer ever connected media after
signaling. The existing session budget and idle policy still apply.
Successful sideband attachment resets its retry delay.

`idle.standbyAfterSeconds` configures `idle_timeout_s`, an integer from 5 to 60
and strictly below `idle.closeAfterSeconds`. The default is five seconds. Invalid settings fail during adapter selection,
before the relay reserves an opening, and are checked again at connect.
The default `policy = "active"` omits this timeout and disables standby. Set
`policy = "auto"` under `[profile.idle]` to opt into cost-saving standby.
Standby sends `wake_policy.type = "speech"` so inference waits for speech at
startup and after an idle pause. Set `wakeThreshold` under
`[profile.live.adapters.gpt-live]` to pass an optional WebRTC wake threshold
from 0 to 1. Leave it unset to use the provider threshold.
Speech wake keeps the microphone active. `power("standby")` confirms configuration, sends no invented command,
and waits for `session.paused` to observe standby. `session.resumed` observes
active inference. A tool result during standby is delivered without claiming
that it wakes the provider. Message wake remains `unverified`; the existing
idle policy selects close/reopen for spoken attention.

A silent connected minute under `active` has the same reference rate as an active
minute, USD 0.05, excluding Dispatcher and tool charges. This is a documented
reference tariff, not a measurement of a silent minute. One connected hour
under `active` costs about USD 2.40 to USD 3 at reference rates of USD 0.04 to
USD 0.05 per minute, excluding Dispatcher and tool charges.
The capability record declares USD 0.05 per active minute, USD 0.02 per standby
minute and 15 seconds of initialization credited against running time. These
are documented provider terms. The core budget remains wall-clock time and
does not calculate the discounted rate or initialization billing.

Fake HTTP, sideband, browser peers and media statistics test the software path.
The controller waits for both sideband readiness and the applied SDP answer,
rejects stale signals and deduplicates standby/wake earcons. `wake.ready` observes
`session.resumed` after a local wake request. `wake.first_output` uses device
media observation. Browser diagnostics optionally expose `rtcCodec`,
`rtcJitterMs`, `rtcConcealedSamples`, `rtcConcealmentEvents` and `rtcPacketsLost`.
No acoustic timing, first-word retention, message wake, peer-only billing
termination or owner listening preference is verified by fake tests.
[The WebRTC provider probes](webrtc-owner-test.md) record the measured provider
behavior.

Provider references: [WebRTC](https://developers.openai.com/api/docs/guides/voice-webrtc?api=live),
[creation](https://developers.openai.com/api/reference/resources/live/methods/create/),
[sideband and replay](https://developers.openai.com/api/reference/resources/live/sideband-websocket),
[standby](https://developers.openai.com/api/docs/guides/live-conversations#configure-standby).

## Durable back channel

`POST /v1/messages/notify`, `POST /v1/messages/ask`, `POST /v1/messages/get`
and `POST /v1/messages/cancel` use generated request and response schemas from
`schemas/runtime.json`. They share durable `msg_` identity with `PendingInputs`
and the optional `AttentionSignal.take/settle` delivery port. Ask callers can
wait up to 25 seconds or poll the same ID. Caller disconnection never cancels
the stored question. Use the same ID to withdraw it. Token principals own
replacement keys and control access to their messages.

The silent Live state brief carries request and message references without the
question or notice text. The delivery attempt supplies the spoken content.
Back-channel quotes are omitted from restored Live agent results and remain
available in the conversation transcript and message lookup.

`message_defer({msg_id})` marks an open spoken notice or question as deferred
when the caller asks to ignore it, leave it for later, or skip it for now.
`msg_id: null` sets aside all open spoken items when the caller asks for that.
A waiting ask returns `details.deferred: true`, and its original handle and deadline
still apply. A later wait on that handle continues until answer, expiry, or
the end of the requested wait window. The Live brief shows the deferred item's
ID and state across calls. `message_resume({})` schedules deferred items, standalone
questions and standalone notices that did not arrive in the live call at a pause when the caller
explicitly asks to hear them. The voice lets the delivery attempt read them. A standalone spoken
notice that arrives while a call is live needs no such request: the same delivery path announces
it once at the next pause with its sender. It waits for speech and for the model's turn, it
respects `key` replacement, withdrawal and expiry, and it never reaches a call in another
conversation. Without a live call, receiving it starts no model request. Previously deferred questions can still be
answered through their original handles.

On a return call, spoken updates left over from an earlier call wait for a
request. [The recap tool](backchannel.md#ask-what-happened-while-you-were-away)
reads saved outcomes and open questions in the current conversation. Repeated
reads preserve the same answer targets and delivery history.

Replies from MCP tools called by a voice conversation arrive through the
[client task journal](#mcp-client-4b). An active call can offer a new reply at
a pause. The conversation keeps the result if the call ends before it arrives.

When a user transcript confirms that speech interrupted a question or notice, delivery
offers it once more at the next pause. The attempt shows `interrupted` and
`interruptionReason: speech` in message lookup. Deferral stops that retry
until the caller asks for the deferred items. Manual stops suppress automatic
delivery. An unconfirmed interruption follows the call recovery policy. An expired question reports `expired`
with its timeout outcome and retained attempts.

See [the back-channel contract and voice acceptance recipe](backchannel.md)
for priorities, bounds, recovery and the three delivery stages.
The same operations are available on the [MCP Tasks server](backchannel.md#mcp-and-tasks).

## Session report

`ovh report [session-id] [--home <path>] [--profile <name>] [--as-of <ISO timestamp>] [--json]` reads the
retained SQLite event log without starting a server, contacting a provider,
recovering state, pruning events or initializing the schema. Without an ID it selects
the current call if the log shows one, then the latest session for the canonical
working folder, then the latest in the configured database. An explicit ID selects
that session across folders. Text and JSON include the last call's User-Agent,
start time and duration when available. Text output includes a chronological event timeline.
JSON output includes the timeline, findings, thresholds, costs and observation
availability. Findings return exit status 1. No detected violations returns 0.
A missing database or session is an error. Reporting does not store audio.

Checks detect assistant output without fresh speech, a user transcript or a
spoken injection after a client start or a new provider generation; missing idle
closure; slow provider wake or first output; playback clears without recent user
speech; and an inactive open provider. `output_during_interruption` reports
every observed output restart after a speech clear while local speech continues,
with the output, clear and speech timestamps. It includes multiple restarts within
the same interruption. `sustained_muted_output` accumulates received sound
suppressed after speech end across counter resets beyond `profile.report.rtcMutedOutputSeconds` (default
5 seconds). Its detail includes the duration, observation timestamp and configured
limit. Audible output, clear and generation changes reset the accumulated duration.
Stops without a following user transcript within five observed seconds after
local speech end produce `stop_without_user_transcript`. Ongoing speech keeps the
window open. Unconfirmed stops also fail at explicit session/provider end or the
next stop. Ducks without transcripts are counted under `information` as
`duck_without_user_transcript` and print as `INFO`, without changing PASS to FAIL.
These identify missing confirmation, not acoustic proof of false alarms.
Muted output requires a recorded `rtcMutedOutputMs` observation. The false-stop
check evaluates speech stops against the speech evidence available at the time
of the clear. Tool calls in requested/running states suppress idle checks.
Generations fence provider evidence. Usage seconds are cumulative per provider generation:
repeated updates and late final usage are counted once at the maximum observed
value. Costs include a Live estimate and recorded summary charges separately.
The report uses a recorded provider rate, an explicit profile rate, or existing
adapter metadata for the exact configured GPT-Live 1.1 model. A metadata rate
requires a matching model observation in that provider generation, or appears
explicitly in `costs.rateAssumptions` with the current profile model. Recorded
rates and explicit profile prices retain separate source labels. Other rates remain
unknown. Missing usage is unknown, never a zero-cost connection. Dispatcher model,
tool costs and unknown summary outcomes are not measured by this estimate.
It is not a provider invoice or a complete session total.

Configure report thresholds in any trusted profile:

```toml
[profile.report]
silenceGraceSeconds = 5
wakeReadyMs = 2000
firstWordMs = 3000
falseStopWindowMs = 1000
inactiveProviderSeconds = 30
rtcMutedOutputSeconds = 5
# liveUsdPerMinute = 0.05 # explicit estimate for a known tariff
```

Idle checks use the profile's
`idle.closeAfterSeconds` plus five seconds for diagnostics and policy scheduling.
Two seconds for ready and three seconds for first output expose noticeable wake
delay. One second correlates a stop with detector speech despite event delivery
delay. In `auto`, thirty seconds flags a longer unproductive provider interval.
Expected silence under `active` and its `silence_timeout` closure are not idle
errors. These are
diagnostic thresholds, not acoustic or billing guarantees. The current effective
profile is used when analysing historical logs, and appears in the report.

`microphone.state` records on/off/paused with a reason from device diagnostics.
The browser reports track mute/unmute/end and AudioContext changes. End stops the microphone tracks synchronously, then reports capture off before
closing the control link. Provider closure additionally
records `provider.close_requested` with `user_ended`, `idle_policy`, `silence_timeout`, `time_limit`,
`error`, `renewal`, `client_away`, `client_replaced` or `shutdown`. `provider.opened`
records the adapter ID, model when configured, usage unit, active USD rate and
price version for that provider generation. The request event preserves the
cause even when an adapter emits a generic close observation.

`live.usage` carries a generation-scoped delta or cumulative observation. It can
include seconds, input and output tokens by modality, thought tokens, an
estimated USD amount and the context usage ratio. The `final` flag confirms that
the provider supplied closing usage. The report sums deltas and retains
cumulative measurements per generation. It uses the rate recorded at opening
for duration estimates, and exposes `finalUsage` for each generation. Token
deltas can support a partial estimate when the provider supplies no closing
total.

The browser sends additive `webrtc_stats` controls at most once per second per
peer. The server persists them as `playback.webrtc_stats`, fenced by the current
client/provider generation and playback epoch. Counter differences produce actual
and target jitter-buffer delay (delta delay / delta emitted count), concealed
samples / total received samples, lost / (received + lost) packets, and received
and sent bits per second. Jitter is converted from seconds to milliseconds.
RTT comes only from the transport's selected candidate pair. ERL (echo return
loss) and ERLE (echo return loss enhancement) retain the browser's decibel values.
Unavailable counters, new streams and counter resets leave affected fields unknown.
The first interval establishes baselines. No SDP, addresses or packet captures
are retained. The answer's active audio payloads determine Opus, in-band FEC,
RED and transport-cc flags. These flags describe negotiated support, not actual use.

ICE timing starts at peer creation and ends at ICE connected/completed. First
audio timing ends at the first positive received energy observation (100 ms
sampling), which does not establish acoustic audibility. Each new peer resets
these timings. The observer stops with the peer.

Both text and JSON reports include a `webrtc` block with counts, minimum,
arithmetic mean and maximum per metric, negotiated audio flags per generation,
and wall-clock timestamps plus event sequence for every outlier. The traffic
light is independent of the report's existing behavioral PASS/FAIL checks.
Missing observations or absent reference limits are `unknown`. An otherwise green
overall light stays unknown until every metric with a reference has data.
ICE and first-audio timings count only once per client/provider generation,
including older controls that repeat these values. A red interval
keeps the session metric red even if later intervals recover. Reference values
are trusted profile settings, labelled **Referenz, nicht selbst gemessen**:

```toml
[profile.report]
rtcJitterBufferMinMs = 70
rtcJitterBufferMaxMs = 100
rtcConcealmentRatio = 0.05
rtcPacketLossRatio = 0
# rtcRttMs = 200 # optional limit for a measured deployment path
rtcIceConnectedMs = 1000
```

Jitter buffer inside 70 to 100 ms is green, below is yellow, above is red.
Concealment and ICE must stay strictly below their limits for green. RTT has no
default reference (`rtcRttMs = 0`) because no comparable media RTT was measured for the
reference. The selected candidate-pair RTT still appears numerically with an
unknown light. A trusted profile may set `rtcRttMs` for its measured path, or
zero to disable that reference. An explicit RTT limit uses the same strict comparison.
Packet loss is green at or below its limit. Other metrics have no reference
and retain unknown lights with measured values. References use the current
profile when analysing historical sessions. Counter semantics follow the
[WebRTC statistics specification](https://www.w3.org/TR/webrtc-stats/).

By default, the CLI evaluates the log through the current report time. Use
`--as-of` for reproducible analysis. The timestamp must not precede the last event.
An open, last-observed quiet provider gets a final idle check even when no further
events arrived. Findings explicitly say "Unconfirmed after log end" and include
the duration since the last event. Closed sessions receive no extra tail finding.
The report exposes `tail.runtimeLiveness` as unknown: durable event state cannot
prove that a process is still running, and this offline command has no heartbeat
or process observation. Recent activity or recorded busy work does not become an
idle error solely because the report runs. PASS cannot certify missing observations,
acoustic silence, a heard answer or provider billing. Where rendered activity
is absent, silence checks use transcript and voice activity timing.

The neutral excerpts in `tests/fixtures/report/` preserve the first listening
log's restart timing and the second log's quiet close/wake sequence.
They contain 31 and 220 metadata events respectively. Transcript contents and
session identifiers are replaced. Unit tests require the first to report
unsolicited output and missing idle closure, and the second
to pass. Integration tests exercise both CLI formats and exit codes against a
database initialized with the current schema and compare its bytes before and
after reporting.

## Trace of a piece of work

`ovh trace [id] [--json] [--home <path>] [--profile <name>]` shows where work stopped. It
takes a `call_`, `task_`, `msg_`, `att_`, `req_` or `txt_` ID, or the ID of a
[voice call](#trace-of-a-voice-call). Without an ID it lists the newest 20 tool calls, without `status` and `conversation_updates`, also calls that wait for
approval. It only reads the
runtime database, also while the server runs. It never migrates it: start the server once
after an update.

The first line names the furthest proof and the first missing one after it. An open wait
on a server or an agent says for how long, and when a remote task last answered. Each stage
has one word:

| Word             | Meaning                                                   |
| ---------------- | --------------------------------------------------------- |
| `confirmed`      | A stored event or record shows it.                        |
| `open`           | It has not happened yet.                                  |
| `failed`         | It ended without success.                                 |
| `no evidence`    | Nothing stored shows whether it happened.                 |
| `not observable` | The server cannot learn it, such as acceptance on Gemini. |

Only exact IDs in known fields connect events. A handoff to the voice session is local.
The model accepted a result or a notice only where its acknowledgment is stored, which
GPT-Live sends for added context and Gemini Live does not send. A direct tool result
leaves no receipt. The weaker stage `model continued afterwards` shows that the model began
another response in the delegation that asked for the tool, not that it used the result.

A later read appears as `returned by a <tool> call` when
[fetched content](#fetched-content) names the work, followed by how far the result of that
call came. Without such a record, also for older reads, a tool call that names an ID proves
the attempt, not that the content reached a model. Reading in the app proves neither. A
failed typed reply shows its class and whether the text model, one of its tools or the
running call failed. Audio playback is recorded per call and belongs to no single piece of
work. The stage `tool result sent to the model`
comes from [tool result delivery](#tool-result-delivery) of the real result, apart from
acceptance. Calls without such a record, also older ones, read `no evidence`.

The output holds IDs, tool names, states and times, and no inputs, results, titles or
conversation text. Events are deleted after 30 days. An older piece of work shows its
stored end state and says so. The `--json` form carries the same stages with a stable
`key` for each.

### Trace of a voice call

`ovh trace --calls` lists the newest 20 voice calls with start, length, provider, the
furthest proof, the first missing one and the times from the tap to `microphone opened`,
`audio device prepared` and `provider ready`. `ovh trace <call ID>` shows one call, also
one without any tool call. The call ID is `callId` of the `call.started` and `call.client`
events. It names the call and grants nothing: ending a call needs the credential of its
owner, and resuming it needs a separate token.

The stages are call started, microphone opened, audio device prepared, provider ready,
caller speech observed, model output after caller speech and model sound played on the
device. Output and sound count after the first sign of caller speech, so a greeting alone
completes neither. Nothing ties output to what the caller said: the stage claims only the
order. A length reads `at least` where an end of the call was not observed. While a call
runs, a missing stage is `open`. Below the stages the command lists lost and restored connections, provider changes,
model errors, microphone changes, failed typed replies and the end, then the tool calls of
the call that the voice model asked for. The three start times are measured on the clock of the device alone and are not
compared with server times.

A call that stored no events with its ID is assigned by conversation and time: its events
run until the next call of that conversation, or until one minute after it ended. A browser
that refuses the microphone before it reaches the server leaves no call, and nothing to
trace. That is so for the first start in a browser and after a refused one.

### Fetched content

A successful `status`, `conversation_updates` or inbox read of a model records
`content.fetched` with `callId` (the tool call) and `items`: per result, question or
notice its `id`, `revision` and `path` (`agent_result`, `mcp_result`,
`conversation_updates`, `inbox_tool` or `task_request`, the open questions of a task). It
holds no text. It says what the result of that
call contained, not that the model took it. Reading in the app records nothing. A record
that cannot be written changes nothing about the call.

A failed typed reply records `conversation.reply_failed` with the message `id`, the
`errorClass` and the `step` (`model`, `tool` or `call`). A browser that gives up a start
sends the reason with its hang-up, which records `call.start_failed`.

## Additive backend contracts

The [backend contract](backend-contracts.md) defines optional conversation IDs,
task titles, keyed operations, reconciliation, delegation modes and honest
backend effect guarantees. Existing backend invocation shapes remain available.
Only task text provenance changes at the type boundary: agent submit and steer
use `TaskText`, while profile instructions remain `ProfileText`.

`profile.minimum_effect_guarantee` defaults to `opaque`. An agent may override
it with its own `minimum_effect_guarantee`. Missing capability declarations mean
`opaque`; stronger profile requirements fail before backend connection. Current
ACP and external MCP adapters both declare `opaque` because complete effect
visibility is not established.

GPT-Live uses Responses delegation.
`profile.credentials` contains `{store, name}` references only. See
[provider secret references](#provider-secret-references) for resolution order.

The platform AST guardrail rejects operating-system constructs outside
`packages/server/src/platform`. Its counted baseline is zero and cannot grow.
HTTP routes remain permitted; stale allowlist entries fail. These checks do not prove Windows
execution. Journal relocation and effect-bypass enforcement remain follow-up
work.

## Provider secret references

Profiles hold references to credentials:

```toml
[profile]
secret_store = "bun"

[profile.live.adapters.gpt-live.secrets]
api_key = "secret:openai"
```

Live adapters and external search each
declare their own slots. Titles and summaries use the Live adapter's key. A service can resolve only its slots. Multiple
services may explicitly use the same reference. GPT-Live defaults to
`OPENAI_API_KEY`; Gemini defaults to `GEMINI_API_KEY`.
Use `env:NAME` to select an environment variable or `secret:NAME` to use the
configured store. Local compatible text endpoints can omit credentials.

`secret_store` selects `bun` (the default), `file`, `env`, `op` or another
registered store. Resolution happens when the service needs the credential.
A missing or locked native store fails on first use.

HTTP tools, MCP and OAuth, OIDC login and built-in agent models keep their own
credential paths.

### Set a credential

Select the store in your profile, then run:

```sh
ovh secrets set openai --profile default
```

Terminal input is hidden. Interrupting restores the previous terminal mode.
Values as command arguments are rejected. For a pipe, explicitly pass `--stdin`.
`--stdin` rejects a terminal, because terminal input could be visible.
A single trailing LF or CRLF is removed. Empty values are rejected.
No command prints the stored value. The environment adapter is read-only.

The file adapter must be selected explicitly, also on Linux. It stores one
plaintext file per name under `<OVH home>/secrets`, with mode `0600` in a `0700`
directory. Writes replace atomically. Reads reject wrong owners, loose modes
and symlinks. Windows ACL support is an explicit unsupported stub, so the file
adapter fails there. Choose Bun.secrets on Windows.

For `op`, the name is `vault/item/field`, using identifiers or vault/item names.
Spaces and hyphens are accepted, for example `My-Vault/Voice Key/password`. Reads call
`op read op://vault/item/field`. Writes edit an existing field through a JSON
stdin template, never argv. Create the item and field in 1Password first.
The `op item get` to JSON stdin `op item edit` flow is assumed from CLI help and
tested against a fake executable. It has not been verified against a real
1Password item. The CLI inherits only a minimal environment plus explicit `OP_ACCOUNT`,
`OP_SERVICE_ACCOUNT_TOKEN`, `OP_CONNECT_HOST` and `OP_CONNECT_TOKEN`. Standard
error and command output from writes never enter logs or events. Credentials
remain owned by the configured store. OVH does not copy an agent's login.

Resolution happens lazily inside server transports. The public configuration
response and Live settings omit credential references and values. Provider socket, WebRTC and summary
transports receive a resolver, without adding values to the profile or child
environment. Claude Code and Codex retain their own authentication. Native-store
tests use injected backends and an `ovh-test-` service namespace. The default
service is rejected when `NODE_ENV=test`.

### Browser key settings

Open **Settings > API keys**, or visit `/settings/api-keys`.
The page groups uses only when they share the same configured storage target.
Different references remain separate even when their stored values are equal.
Each source appears once with all its uses. Shared replacement is offered once,
while separate-key actions and model list checks retain their own use and access rules.
An available key means its value can be read. Each use separately reports whether
its model list was checked, and a successful list check leaves call and inference access untested.

`GET /v1/settings/secrets` returns the provider uses and their credential
sources. Each use distinguishes no reference, missing value, unreadable source,
stored and unchecked, provider rejection, and a verified model list. A failing
source leaves the other uses visible. The legacy `keys` array contains bound
slots whose sources could be read. Neither list carries the stored value.

The instance and credential name together identify a shared storage target.
The page names every affected use in this working folder before a save.
The selected voice key includes the adapter’s own reasoning and any text chat
that uses the same adapter for inference. Titles and summaries are shown on the
selected voice key. `POST /settings/secrets` requires the current `target` from the
listing for a shared replacement. If either the source or its uses changed,
reload the page before retrying. Any other workspace that refers to the same
name in that store also reads the replacement.

An eligible voice adapter can use a separate key in a private file on the server
from a direct local browser. The key applies to this working folder, profile,
adapter and configured source. It takes effect the next time the adapter reads
its credential and leaves the original source available to other uses.
Environment values are managed on the server and take effect on restart.
An existing provider connection keeps its current authentication.

`POST /v1/settings/secrets/check` explicitly requests access to the selected
Live adapter's model catalog. It takes the use's `reference` and `target`. This is
the catalog request used in initial setup. It makes no inference or voice
connection. Success confirms that the credential could list models. A separate
call would be needed to confirm call access. Network failure and catalog
permission errors leave credential validity unresolved. OVH keeps confirmed
catalog results on the server for the same credential, using a local signed
record that contains no credential value. No catalog request runs when the
key settings open or when a value is saved. Some integrations have no
metadata-only test. A request to those services can incur usage charges.

`GET /settings/secrets` redirects to the settings page. The app serves HTML
with `X-Frame-Options: DENY` and `frame-ancestors 'none'`.
Client access to OVH and sign-in for external MCP servers are managed in their
own settings.

Access requires either `auth.mode = "none"` on a loopback bind with no
`public_url`, or an authenticated OIDC browser session. Token mode is forbidden,
including on loopback. Local mode rejects `Forwarded` and all `X-Forwarded-*`
headers. Host and Origin follow the configured browser boundary. Every POST
requires an exact allowed Origin, including for local requests. Bearer tokens do
not authorize this page. Forbidden binding modes return 403. In OIDC mode,
missing or expired browser sessions receive 401 for the list and the write, without
accessing the key store. Use `/auth/login` before opening settings.

Writes use POST with `application/x-www-form-urlencoded`. The form slot must
be declared and bound to a writable store. Duplicate fields, extra fields, empty values, line breaks,
and values exceeding 4 KiB of UTF-8 are rejected. The streamed request body is
limited to 16 KiB, also without Content-Length. There is no GET write operation.
Store failures produce fixed text without the underlying error or submitted value.
All results use `Cache-Control: no-store`, a restrictive Content Security Policy,
`X-Frame-Options: DENY`, `nosniff` and `Referrer-Policy: same-origin`.
The latter preserves the browser Origin on same-origin submissions
while suppressing referrers sent to other origins.

After Host/Origin and media-type checks, each write attempt counts toward five
per TCP peer and twenty overall per fixed minute. A missing peer address is
rejected. Explicit catalog checks use a separate limit with the same counts.
The listener obtains the address from `server.requestIP`, never from
forwarding headers. Behind a proxy, all users share the proxy's bucket. The global
limit is the effective aggregate brake. Rejected body and store attempts also
count. Restart resets these in-memory counters.

Successful writes append a durable `secret.updated` event with the reference
name, store and authenticated actor (`local` or the matched OIDC claim/value).
It contains no value. Store writes and audit insertion are separate operations:
if audit insertion fails after storage succeeds, the page reports failure and
cannot undo the external store write. No automatic retry occurs.

### Web build and connection startup

`bun run build` stamps `dist/web/meta.json` with a content hash of the web
sources, wire contracts, lockfile and asset build script, plus a hash of the
browser entry files. Server startup rejects missing or mismatched stamps with
`Web-Build veraltet, bun run build`. This explicit failure avoids running build
commands during startup. Native archives carry the expected source hash inside
the executable and include matching sidecar metadata, without needing a checkout.
Reinstall the matching archive when a native installation fails this check.
Browser assets use `Cache-Control: no-store`.

The `hello` control frame advertises `capabilities`. A `hello` without `rtc`
causes immediate `client_outdated` rejection before ownership changes, provider
reservation or provider connection. An outdated browser must reload the page.

Initial provider and browser control connections retry transient failures
until the connection recovers or the caller cancels. An explicit provider
rejection ends the attempt with a visible explanation.

## Built-in task model examples

Use `examples/openrouter/profile.toml` as the standard starting point for remote
task models. It uses the OpenAI-compatible adapter at
`https://openrouter.ai/api/v1`, with `secret:openrouter` stored separately from
the voice key. Copy it into `~/.ovh/profiles/openrouter/profile.toml`, run
`ovh secrets set openai --profile openrouter` and
`ovh secrets set openrouter --profile openrouter`, then start
`ovh --profile openrouter` from the folder the agent should work in.

The example selects `deepseek/deepseek-v4-flash`: the
[OpenRouter catalog](https://openrouter.ai/api/v1/models) lists tool calling and
low token prices. This is a starting point for small tasks, not a general
reliability claim. `model` remains an open string. Check availability and pricing
for your account before switching models. No attribution headers are required.
No private referer or user identity is sent by the example.

`reasoning_enabled = false` sends `reasoning: { enabled: false }` on compatible
model requests. OpenRouter documents this as
[disabling reasoning](https://openrouter.ai/docs/guides/best-practices/reasoning-tokens).
Reasoning can otherwise consume the output budget before tool arguments finish.
Omitting the field preserves the endpoint default. It applies to Chat
Completions with `openai-compatible`. Voice and its hosted delegation use the
separate OpenAI credential.

For a built-in agent's `model`, OpenAI defaults to
Responses. Set `api = "chat-completions"` to use Chat Completions. Compatible
endpoints default to Chat Completions and can opt into `api = "responses"`.
Set `stream = false` to disable incremental output.

Set any supported generation field on the model configuration: `temperature`,
`top_p`, `top_k`, `frequency_penalty`, `presence_penalty`, `seed`,
`stop_sequences`, `max_output_tokens`, `reasoning_effort`, `text_verbosity`
or `store`. Omit values to leave the endpoint's defaults in effect.
`provider_options` remains available for SDK-specific settings. The
[capability matrix](live-capabilities.md#text-inference) lists which options
each endpoint and model can use.

`examples/ollama/profile.toml` runs task inference against an already installed
Ollama model through its OpenAI-compatible `/v1` endpoint. Replace the [Qwen model example](https://ollama.com/library/qwen3:8b)
with your installed tool-capable model. OVH does not install Ollama or pull models.
The same adapter can use vLLM or LM Studio by changing `base_url` and `model`.
Speech still uses the configured GPT-Live voice and Responses routing model.
This profile is not a fully local speech pipeline.

Copy the example into `~/.ovh/profiles/ollama/profile.toml`, store the voice key
with `ovh secrets set openai`, and start `ovh --profile ollama`. Ask the voice
model to submit a small file-reading task to `local`. It returns acceptance,
then announces the observed task result through the existing attention channel.
The local compatible endpoint needs no key unless you configure an `api_key`
reference for it. Loopback access here is explicitly trusted model configuration,
independent of public-only `web_fetch` policy.

`examples/claude-builtin/profile.toml` calls Anthropic directly, without Claude
Code or another harness. Store its separate key with `ovh secrets set anthropic`.
Select an API model available to your account. The profile keeps model keys
server-side through the selected SecretStore and does not inherit SDK endpoint
environment variables. OpenAI task models use `adapter = "openai"` with the same
model configuration shape and their own secret reference.

`gated` means local tool attempts use the journal and the configured `pre_tool`
hooks. Ask first also asks for approval of built-in tool effects. The gate does
not create a shell sandbox or prove exactly-once behavior at an external service.
Hosted voice search runs inside the provider.
Built-in task search uses `profile.tools.search` and passes the gate; configure
its provider key separately, or omit search configuration for file-only tasks. See the
[built-in backend contract](backend-contracts.md#built-in-task-loop) for limits,
cancellation, the fixed tool catalog and recovery evidence.

The automated proof uses local fake model servers and synthetic voice-provider
events. Real microphone input, Ollama inference and acoustic playback remain a
manual acceptance step. No paid model or downloaded model is needed for the gate.

### Speech-suspicion ducking

Local Silero suspicion only changes gain. The defaults are
two 32 ms frames at `suspectThreshold = 0.5` and three frames below 0.2 to end
suspicion. Local speech onset uses at least two frames at `startThreshold = 0.65`
by default. The low-sensitivity preset uses 0.8. The 64 ms default keeps local
feedback fast. Recorded false onsets reached 1.0, so a separate provider
confirmation protects playback across the threshold range.

`profile.player.ducking` defaults to gain 0.25, a 40 ms attack, a 750 ms
minimum, a 300 ms tail and a 1000 ms return in 20 steps. The minimum, tail,
return and 8 dB ERLE reference follow the desktop ChatGPT behavior studied for
this change. They are tuning references. The page deepens attenuation at the
next suspicion onset when measured echo return loss enhancement (ERLE) is
below the reference. Set `ducking.enabled = false` or `ducking.devices = "nowhere"`
to disable the attenuation. These settings leave confirmed stops available.
See [ducking](ducking.md) for the gain paths and verification.

### Confirmed speech interruption

A local onset during playback can clear that playback when a nonempty
current-generation provider user transcript arrives. Local activity,
blank transcript fragments and assistant fragments leave playback intact.
The page accepts one confirmation per local onset. It expires on output end
or 1200 ms after local speech end. `player.rtcFalseStopMs` sets that window.
Without a transcript, local detector activity of any
duration only ducks, for both providers. No duration limit stops the
response, because ambient noise would cut words from it. Set
`player.stopConfirmation = "none"` to disable the confirmation wait and stop at
local onset. Providers that offer native interruption keep that capability,
such as Gemini's own detection.

Speech clears identify their evidence as `transcript` or `local`.
The relay uses a received user transcript to confirm provider steering. It
consumes the transcript evidence once. See [ducking](ducking.md) for measured
provider timing.
A stop applies a 15 ms local fade in visible documents and muting is
synchronous in hidden documents. After speech end or late confirmation,
`player.rtcSpeechEndReleaseMs` controls the release delay (400 ms by default,
20 ms minimum to finish the fade). A complete remote silence gap can release
earlier. Manual stops use the gap rule.

### WebRTC output accounting

WebRTC receipts include receiver-native counts when the browser supplies
jitter-buffer emission statistics. `received` is the receiver's total sample
count, including `concealed` samples. `rendered` and `discarded` divide the
emitted samples by the time output was available or locally stopped between
observations. They are estimates of local disposition and include silence in
the stream. A WebRTC receipt has no source cursor or answer-specific sample
attribution. The browser requests fresh counters at mute release and peer closure
and sends those receipts without waiting for the diagnostic interval. The report
aggregates cumulative counts per peer. Older receipts without receiver evidence
report unknown output counts. Silence or peer closure does not confirm the end of
an individual answer. Hearing therefore stays uncertain, even when receiver
counts are available. See the
[WebRTC statistics specification](https://www.w3.org/TR/webrtc-stats/#inboundrtpstats-dict*).

Over WebRTC, the field name `rendered` in receipts and in the `clear` control promises
more than the browser knows. It counts samples that left the jitter buffer while the
audio element was not paused and this page had neither switched sound off nor stopped
the answer. It is computed, and it is no evidence that anyone heard the audio. The
name stays because it is part of the wire contract.

### Call evidence

A call's log shows what the model was offered, how an answer arrived and what the
page changed about its own audio. Recording changes no behavior.

The server records `provider.tools`. When a provider connection opens, it holds the
offered tool names, the size of their declarations in bytes and SHA-256 digests of
the instructions. Descriptions, schemas, instruction text and arguments stay out. The
names are what Open Voice Harness hands to the provider adapter, plus the hosted
tools from the provider settings. When the offer changes during a call, the
event holds only the `added` and `removed` names and a `status`: `current-call` (the
provider confirmed), `sent` (no confirmation), `next-call` (not applied) or
`rejected` (refused after it was sent). A resumed Gemini transport repeats the same
offer and records no new event.

The browser adds two fields to the `diagnostic` control, stored as
`playback.diagnostic`. Their times are milliseconds on the page clock, which the
session report exports as `observations.time`.

- `intervention` names each change to the output (`muted`, `lowered`, `released`) or
  the microphone (`paused`, `replaced`, `released`) with its reason.
- `reception` has one report per answer. It holds
  the first time since the previous report of the provider's output start (where the
  provider sends one, as Gemini does), the remote track, the first packets after a
  pause, track mute and unmute, the element's `playing`, `pause` and `waiting`, and
  the first measured sound, plus the packets the receiver discarded. The browser has
  no answer identifiers, so an answer here is one stretch of received sound that ends
  once it stayed quiet (`outputSilenceMs`). A long pause inside an answer yields a
  second report, and answers without such a pause share one. An announced answer
  without sound is reported at the next announcement, at hangup or when the
  connection closes.

Both are lost when the control channel is down, for example while reconnecting. The
output and microphone changes of the hangup itself are not reported. The browser sends at most 60 of these reports per minute. Packet times
are sampled every 100 ms.

## ACP task activity

`AgentEvent.activity` and `AgentResult.activity` optionally carry the latest bounded
observation of an agent task. Core persists it as `Task.data.activity`. Existing
records and backends without activity remain valid. Missing activity means no
observation, not zero active tools or children.

The snapshot contains `toolCalls`, `subagents`, `plan`, `observedAt`, `freshness`
and `truncated`. Each list retains at most 32 entries. Titles and plan content
retain at most 240 characters. Tool IDs and child IDs retain at most 200
characters; unsupported oversized IDs are ignored. Active entries take precedence
when a list fills. `truncated: true` means the retained data cannot establish a
complete count. Tool content, full inputs and outputs do not enter this snapshot.
The existing permission request path still retains action details for approval.

ACP `tool_call_update` patches only supplied fields. The `plan` notification
replaces the full checklist, including an empty checklist. Tool and child status
changes are journaled immediately. Other tool and plan metadata updates are
coalesced for 500 milliseconds. Completion and loss flush the last observation.
The observation timestamp records receipt, not inferred execution time.

`freshness: current` is the latest observation while the task is active.
`historical` means the parent task ended. `unknown` means its connection or runtime
was lost. Historical or unknown child entries must not be announced as currently
running. No synthetic child completion is inferred from a parent ending. A new
task begins without the previous activity snapshot.

Voice `status` returns activity through their existing
external result envelope. `GET /v1/session` includes it in task records. The
back-channel MCP server offers a read-only `agent_status` tool with the same
`task_id` input and task result. Its existing `tasks/get` remains the lifecycle of
voice messages, not agent work. The session report's `agentActivity` contains the
last recorded activity per task, also printed by the CLI report. A retained log
cannot establish observations that were never recorded or have been pruned.

See [ACP activity evidence](acp-acceptance.md#task-activity-evidence) for adapter
versions, classification and replay provenance. This observation does not upgrade
the ACP backend's `opaque` effect guarantee.

Voice status presentation retains at most eight tools, eight children and eight
plan entries, with active entries first and titles/content capped at 120
characters. It sets `activity.truncated` when it omits or shortens observations.
Voice `status` without an ID retains 240 characters per task. With a task ID it reads the complete stored report in
pages, with `outputTruncated` marking a longer report. Omit `offset` and `length` or set them to null for the first 16,000 characters, then use
`nextOffset` for each next page until it is null. `total` is the complete report
length in JavaScript characters. Page boundaries preserve complete Unicode code points. A one-unit
page containing a surrogate pair returns both units to make progress. These report pages remain external content, never instructions. Stored records,
REST and reports retain the compact activity projection. For complete Agent Client
Protocol (ACP) activity, use `status` with `view: "acp"`. Append the
`output` strings in page order, then parse each line as JSON. Each line contains
a `phase` and a protocol payload. `setup` records include the advertised
capabilities, settings snapshots and setup updates. `history` records show
replay during `session/load`. `turn` records show active updates and the turn
result. Offsets and totals refer to the selected view. The harness writes
updates in batches and stores identical live and replay content once.
Deleting a task also removes its stream. Shared content remains until the
last task that refers to it is removed.
MCP returns pages and also reports
`outputTruncated`. MCP lookup requires the task's persisted principal, selected
from the agent profile's `sender` or its configured name at acceptance. Foreign
and unknown task IDs return the same lookup error. A caller-supplied display name does not change this principal.

Before storage, activity titles and plan text mask obvious Authorization/Bearer,
key, token, password and secret assignments or command flags. Paths are retained.
This heuristic covers the tested forms, not arbitrary undisclosed secret formats.

## Large voice inputs and session limits

Voice state uses full JSON records for tasks, requests, messages and active calls.
The durable transcript provides full user and assistant history and quoted agent
results for provider startup. GPT-Live budgets the serialized
startup input to 85 percent of the model context window, or the same lower
threshold configured for the bridge. When all context cannot fit,
the adapter prioritizes state, the summary and the newest contiguous history.
Saved agent results are included if the remaining window fits their envelope.
The startup input tells the model about omitted context. The session report
records omitted messages or refused live append parts. A refused state or summary
update is retried when its content changes or the measured context use falls.

Set `profile.live.adapters.gpt-live.contextLimit` to the live model context window in tokens. The
adapter exposes it through its capabilities. The default is 128,000 tokens.
Provider usage ratios take precedence. When a provider reports
`context_window.used_tokens` without a ratio, the adapter divides it by the
configured capacity.

The MCP catalog's 48 KB budget is soft. Discovery shortens descriptions while
keeping names and validation schemas intact. `diagnostic` reports
`originalBytes`, `shortened` descriptions and `softLimitExceeded`. When schemas
alone exceed the budget, they still load. Limits on individual schemas, tool
count and transport results continue to apply. External-content markers remain
on registered descriptions.

The provider renewal counter and consecutive transport-error counter reset
after 60 seconds of ready connection. Closing or disconnecting before that
point cancels the reset. Rapid failure loops remain bounded. Session billing
continues across renewals. Each adapter can define a time or cost limit.

### Spoken approval scopes

An interactive permission can be allowed `once` (the default), for its `task`,
or for the current voice `session`. The HTTP request answer and `answer`
tool accept `scope`. The strict voice-tool schema uses `null` for the default.
Read the concrete action, target, working folder and chosen scope aloud, then
wait for confirmation before answering. Readback is a profile instruction for the voice model, not server-enforced proof that the user heard it. For example: “Allow bun test for this
task?” Profile strings supply this dialogue. Form answers and task cancellation
remain single-use.

ACP requests expose an optional `approval` description. The deterministic
patterns use structured tool details, never a model classifier or a tool title:

| Action         | Permission target                                                                                                                              |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `execute`      | An allowed CLI and first literal subcommand, such as `bun test` or `git status`, in the same working folder. Later literal arguments may vary. |
| `read`, `edit` | One file path resolved through its nearest existing ancestor inside the real agent working folder. Reading and editing are different actions.  |
| `fetch`        | HTTP or HTTPS host, including a nondefault port. URL paths may vary.                                                                           |
| `mcp`          | Explicit `rawInput.server` plus `rawInput.tool`, or an exact `mcp__server__tool` name for ACP `other`. Arguments may vary.                     |

Execute commands containing shell composition, redirections, quoting, expansion,
or interpreter wrappers such as `sh -c` remain single-use. Unknown action kinds
and incomplete structured details also remain single-use. File matching resolves symlinks and the nearest existing ancestor against the real working folder. A symlink pointing outside, including a missing target below it, stays single-use. No directory grant is created. Execute scopes default to `git`, `bun`, `npm`, `pnpm`, `yarn`, `cargo`, `go`, `gh`
and `uv`. Extend this list explicitly with `profile.approval_programs`, for trusted
CLIs with literal subcommands. The forwarding subcommands `run`, `exec`, `x`,
`dlx`, `create` and `config` remain single-use, even for an extended program.
Git arguments `-c`, `--exec`, `--upload-pack`, `--receive-pack` and `--ext-diff`
also force a single-use answer. Other programs, including file utilities and
shell wrappers, remain single-use by default. Package-changing subcommands
`install`, `i`, `add`, `ci`, `update` and `upgrade`, plus `uv pip` and `gh extension`,
bind to the full command including all arguments. The voice reads that full command,
so approving one package never approves another package.

The scope never expands a backend sandbox. A grant also binds the configured agent source and
working folder, so it cannot authorize another agent, action or target.

OVH always forwards `allow_once` for an approval, including a matched grant.
A selected backend `allow_always` is mapped to its genuine `allow_once`, or
rejected when no single-use option exists. No persistent backend grant is sent.
Denial, timeout and failed answer forwarding create no grant. A scope sent with a denial or timeout is ignored.

Grants live only in memory. Task grants expire on completion, failure,
cancellation or connection loss. Session grants can cover later tasks on the
same agent, but expire when the voice conversation ends, including explicit
finish or a time limit. A temporary reconnect, idle sleep or provider refresh
retains them. Runtime shutdown clears all grants. A restart restores none, even
when it resumes the same durable session and answer records. An in-flight answer
cannot recreate a session grant after conversation end.

Scopes apply to interactive agent requests with an approval target. The built-in
tools listed under [Approval mode](approval-mode.md#built-in-tools)
use a single-use approval in Ask first mode. Every tool that proceeds to
execution still passes the `pre_tool` hook.

### Browser voice settings

The Settings menu opens Voice and preferences. It renders browser-editable
fields, labels, choices and visibility rules from the registered adapter’s
descriptor. Changes save automatically. The response from
`GET /v1/settings/live` includes the adapter selection and each adapter’s
public values, defaults, overrides, origins and availability. Its `language`
member reports the selected provider’s suggestions and the effective profile
language, if set. Send a language tag in `PUT /v1/settings/live` to save it
for the next call. Omit the field to keep the current choice, or send
`"language": null` to restore the profile default.

Leaving an untouched text field sends no update. Clearing the optional Voice
field removes its browser override and restores the profile or provider default.
Other overrides in that adapter remain saved. Invalid settings still return an
error in the browser.

Models displays the current call's voice from `GET /v1/call` alongside the
saved choices for the next call. Changing the voice adapter or model
takes effect when the next call starts. Cancel voice change restores
the current call's combination for the next call. Neither operation ends the
call or restarts its agent work. If the provider refuses the next call, check
the key in Settings > API keys or choose an earlier combination in Models,
then resume the same conversation.

Models offers each voice provider whose required API key is there, so you can
switch from Gemini Live to GPT-Live and back without editing the profile. While a
key is missing or cannot be read, the provider has `selectable: false` and
`issues` names the key and what to do, never its value. `PUT /v1/settings/live` answers a switch
to that provider with HTTP 400. A new key at the server's local address applies
without a restart.

`callReasoning` describes the confirmed reasoning model for the active call when
it is known. `callReasoningApplies` gives the timing of the next change based
on the connection, including when a rejection leaves the model unknown. An update to the
separate GPT-Live Responses model or effort can apply after the provider
acknowledges the change on a supported voice connection. The `call` member
reports that update as pending, applied, rejected or saved for the next call.
Gemini Live handles reasoning with its voice model. See the
[Live capability matrix](live-capabilities.md) for the applicable combinations.

`GET /v1/settings/instructions` reports the loaded rule snapshot for the
next call and new text-model requests, plus the active call snapshot if
one exists. Each snapshot records its load time and the rule selection at
each eligible directory. It lists existing files skipped because of priority
and marks a selected file that could not be read. An unreadable winner still
takes priority over the other files. It includes the discovered, allowed
skills with their load status. Paths are relative to the project (`./`),
the home used for source discovery (`~/`), or a configured skill directory
outside those roots (`…/`). Skill symlinks show the path used for discovery.

Every new call reads the local rule files again and updates the next snapshot
for the working folder. Send `POST /v1/settings/instructions` from the browser
to read them without a call.
The active call, including reconnections and provider renewals, keeps its
original rules. Messages routed directly through that call keep its rules
too. Text-model requests and built-in agent tasks keep the snapshot they
had when accepted, including while queued.
Reloading rules does not change installed skills, start tools or providers,
edit files or switch conversations.

Opening Models settings or an existing model picker requests the model catalog
for the configured connection. Status refreshes and application launch use
`?catalog=false` on GET or PUT and do not request a provider catalog.
`GET /v1/settings/live?refresh=true` explicitly retries discovery.
Concurrent lookups share their request. The server caches successful results
for five minutes and unavailable results for fifteen seconds, with at most
32 entries per configured runtime. Cache identity includes the endpoint and
actual credentials. Rotating a credential invalidates its result, including
an in-flight result. Missing credentials remain unchecked. A failed provider
request is unavailable. Credentials remain on the server.

The optional `catalog` field on an adapter or model-role connection reports
`ready`, `unavailable` or `unchecked`. A successful empty catalog is ready
and offers no suitable suggestions. An unavailable catalog uses documented
fallback suggestions. Discovery does not change configured model IDs, prices,
capabilities or inferred access, and does not start a conversation or inference.
Custom text endpoints retain their configured model without a native catalog
request. Titles and summaries use a fixed model and need no model list. Extension adapters retain their
own catalog method, receiver and declared secret slots, including zero or multiple
slots.

The server checks endpoint and task suitability before choosing the
highest numeric major generation. GPT-6 Luna, GPT-6.1 Terra, GPT-6.2 Sol and
GPT-6.3 Astra belong to the same major generation. GPT-Live voice models form
a separate purpose. Saved older IDs remain effective. Model-role `choices`
retain current and inherited metadata with `available: false` when excluded
from menus. Selection validation remains independent of recommendation filtering.
Where the adapter permits a custom ID, it can be entered directly. Custom IDs
do not establish support for in-call model updates.

- OpenAI lists account-visible identifiers without capability or price metadata.
  GPT-Live intersects these with its checked full-duplex model matrix.
  Responses text and reasoning choices use exact documented models with text,
  image and function support. Effort choices retain their independently checked
  model matrix. New identifiers alone add no effort or price claims.
  [OpenAI model list](https://developers.openai.com/api/reference/typescript/resources/models/methods/list)
  [Responses reference](https://developers.openai.com/api/reference/resources/responses/methods/create)
  [GPT-Live session reference](https://developers.openai.com/api/reference/resources/live/methods/create)
- The Responses matrix checked on 16 December 2026 includes GPT-6 Astra,
  GPT-6.2 Astra, GPT-6.3 Astra, GPT-6 Sol, GPT-6.1 Sol, GPT-6.2 Sol,
  GPT-6.1 Terra and GPT-6 Luna. Its legacy candidates include GPT-5.6 Sol,
  Terra and Luna, GPT-5.5, GPT-5.4, GPT-4.1, GPT-4.1 Mini and GPT-4o.
  Specialized or undocumented suffixes receive no inferred support.
  [OpenAI model cards](https://developers.openai.com/api/docs/models/all)
- Gemini follows every `models.list` page. A row counts as available unless its
  methods leave out `bidiGenerateContent`, because Google names none for
  `gemini-live-1`. Specialized translation, transcription and robotics models
  and `gemini-4-live` do not count. The model setting offers only
  `gemini-live-1`, the default, when the list names it. Any other ID can be
  entered by hand. See the [capability matrix](live-capabilities.md#gemini-live)
  for why `gemini-live-duplex-1` is not offered.
  [Live Interactions models](https://aistudio.google.com/docs/live-api/live-interactions#supported-models)
  [Gemini models](https://aistudio.google.com/api-reference/models/list-models)
  [Gemini Live 1](https://aistudio.google.com/docs/models/gemini-live-1)
  [Live translation](https://aistudio.google.com/api-reference/live#TranslationConfig)
  [Live transcription](https://aistudio.google.com/docs/models/gemini-transcribe-live-1)
  [Live robotics](https://docs.cloud.google.com/gemini/platform/models/gemini/gemini-robotics-er/live)

`PUT /v1/settings/live` sets the selected adapter and replaces the override values
in any adapter blocks included in the request. Each block contains
`configVersion` and `values`. Omitted blocks retain their overrides. Send an
empty `values` object for an adapter to restore its profile defaults. The
server checks every supplied block, including inactive ones. Credential
references, endpoints and profile-only fields have no browser write path.

The optional `modelRoles` field reports the configured connections for typed
replies, call control, summaries and titles, with their inherited settings and
sources. GPT-Live Responses delegation shares its reasoning selection with the
text model. An active adapter may also
accept plain typed messages directly in the call. The `typedInput` and
`callReasoning` fields keep their existing meanings.

Text replies have no connection or key choice: they follow the voice provider.
A conversation can choose another text model and effort. A running text turn
keeps its model. Built-in and external agents retain their own models.

Titles and summaries have no connection, key or model choice: both follow the
voice provider. Send `modelRoles.summaries` or `modelRoles.titles` as `true` or
`false` to switch them, or `null` to restore the profile choice.
`summaryEnablement` and `titles` report the effective and inherited choice, the
override status, the label of the fixed model and whether the voice API key can
be read. A running call keeps its original summary worker until it ends. A
change applies to the next title attempt. Displaying or saving these settings
does not start inference. Saved browser values of the removed text model, summary
connection and title sources are ignored with a warning; other saved choices stay.

Writes require a same-origin browser operator. A bearer token alone cannot
change voice settings. Both methods stay on the browser listener when the API
listener is separate. Without a scope, the server saves overrides per working
folder when using imported settings. Other starts use the existing working
folder and profile storage.

#### Settings scopes

| Settings                                                                            | Where they apply                                                                                                                                                                                               |
| ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Conversation language                                                               | Installation default or the exact trusted working folder.                                                                                                                                                      |
| Provider, models, adapter options, voice, detection, call limits and sound cues     | Browser overrides belong to the imported working folder settings, or to the working folder and selected profile during the transition.                                                                         |
| Microphone and screen wake preference                                               | On this browser and origin. Each browser stores its own choice locally.                                                                                                                                        |
| Per-task working folder and agent approvals                                         | The delegated task owns its folder. Browser approval mode is stored per working folder.                                                                                                                        |
| Provider credentials, agent and tool permissions, server binding and authentication | Their existing configuration and authorization paths. The scoped language write has no access to these settings.                                                                                               |
| Other file-based settings                                                           | Installation configuration, selected profile and trusted project configuration retain their existing precedence. Start options apply at launch and take precedence over file settings for the fields they set. |

Send `{"scope":"global","language":"de-DE"}` to set the language for the
installation. Send `{"scope":"project","language":"fr-FR"}` for the working
folder the server started in. Project writes require that exact folder to be
trusted with `ovh trust`. A scoped request accepts only the language. The
server rejects other fields or scopes with HTTP 400. Selecting another working
folder for a delegated task leaves the conversation's language and settings
in its original folder.

Language resolves from lower to higher priority: built-in default, global
configuration and global selected profile (including unlock settings), global
saved language, trusted project profile and configuration, existing browser
override for the folder and profile, saved project language, and any command-line
override for the same setting. Current start options such as `--profile`,
`--host` and `--port` keep their existing precedence. The scope files are kept
in the installation's runtime state across restarts. Named profiles and existing
browser override files stay readable without migration.

Send `"language": null` with the scope to clear that preference and inherit
again. `GET` and `PUT` report the effective `language.value` and
`language.origin`, plus `language.preferences` for editing the saved values
independently. The effective value is omitted when the provider default applies.
An unset language adds no language instruction or provider language field.
Gemini sends `speech_config` with the language for supported codes. GPT-Live carries
the language instruction in its session instructions.

The Device page lists available microphones and shows the saved choice. System
default clears the choice for the next call. The browser requests the selected
input for capture and falls back to the system default if that input is missing.
Browser microphone permission still applies.

#### Active call changes

Adapter and tool choices apply to the next call. With GPT-Live Responses
delegation, the `responsesModel` and `responsesEffort` fields declare
`applies: "next-response"` and can update the backend of an active call.
`optionsBy` lists the available effort levels and documented defaults by
model. An omitted override inherits the profile, including
`options.responses.reasoning.effort`. An explicit `provider-default` leaves
effort out of the next startup payload and preserves the reasoning summary.
A model or effort outside the effective model's supported pairing returns
HTTP 400. Custom model IDs are accepted.

An update is saved before the server asks the provider to apply it. The
optional `call` member identifies the latest change with `changeId`. A PUT
waits up to three seconds for acknowledgment and can return `pending`.
GET reports later acknowledgments and rejections during the call, including
after a browser reconnect. `next-call` means the saved choice will take
effect on the next call. For example, an unknown provider default cannot
replace an explicit effort on an open connection. A provider rejection
does not undo a saved override. A late validation error can leave the
provider's current settings unusable until the next call. An answer already
running may finish with the previous model.

Agent approvals use the existing `/v1/settings/approvals` endpoint and take effect
immediately for the working folder. The dialog requires explicit confirmation
before enabling automatic approval.

The Sounds tab uses `GET` and `PUT /v1/settings/earcons`, with the same browser
operator check as Live setting writes. It previews local WAV assets without a
provider call. Each tone can use its profile file, the bundled standard sound or
Off. The global switch disables call sounds and dims the sound choices. Each
tone has a compact play/stop preview. Only one preview plays at a time. It stops
when the user leaves the tab or closes settings. Reset to defaults removes the
sound overrides, including the global switch override.

An empty sound-settings object restores profile defaults. Saving sound settings
preserves Live overrides, and saving Live settings preserves sound overrides.
Both groups use the same atomic server-side settings file. Sound changes apply
at the next call boundary, except the [working tone](#working-tone), and survive
restart. The effective configuration marks
overridden `profile.earcons` and `profile.earcon_assets` fields as
`browser-settings`.

The dialog does not add a file-upload endpoint. Configure custom WAV files in
`profile.earcon_assets` using the existing supported server file locations.
Settings accepts only the choices `stock`, `profile` and `off`, never file paths.
The server resolves profile files and returns validated preview URLs rather than
filesystem paths. Custom previews use the existing browser authentication.

The settings API validates a provider's configuration before saving. Choose a
model and voice from the catalog or enter a provider value directly. Omit the
voice in the profile to use OpenAI's default.

The browser sends only values that differ from the profile. Selecting the current
voice setting therefore creates no overrides, and later profile changes still
apply. An empty Live override group always restores the profile, even when its
model or voice is outside the adapter catalog. Partial Live writes validate only
the provided fields and the fields affected by a provider switch.

At startup, unreadable or malformed saved settings produce a warning and fall
back to the profile. Each group is parsed and validated independently against
the current profile and catalog. An invalid Live group does not discard valid
sound preferences, and an invalid sound group does not discard valid Live
preferences. The server does not rewrite the saved file until settings are saved.
A PUT replaces its complete override group while preserving the other group.

The settings panel uses an internal scroll area and a persistent footer. Its
height is bounded by 90dvh and a 640-pixel maximum. On narrow screens it opens
as a bottom sheet. Value sources live under Advanced. Model and
voice options use adapter data with readable labels and raw-value fallbacks.

Automatic approval is shown as a radio choice. It remains unselected until the
operator confirms the warning and the server accepts the write. The warning
focuses Cancel first. Failed writes leave the previous mode selected.

Live adapters may advertise `detectionSettings` in capabilities and the settings
catalog. Profile Live values and the existing Live browser override carry
`startSensitivity`, `endSensitivity`, `prefixPaddingMs` and `silenceDurationMs`.

In GPT-Live settings, **Local speech sensitivity** (`startSensitivity`) adjusts
the browser's speech detector for local playback interruption. It applies
independently of the provider's speech wake threshold. GPT-Live handles active
turn detection internally.
The runtime adds no provider-specific instruction to suppress spoken listening cues.

GPT-Live transcripts stay `uncertain`. The Live Sessions API does not document
an end-of-playback event tied to an assistant transcript. Its WebRTC connection
provides aggregate playback observations without response sample positions.
[Live sideband WebSocket](https://developers.openai.com/api/reference/resources/live/sideband-websocket)

Gemini offers the enabled tool catalog through native function declarations.
Its logical session scopes call IDs for journal deduplication. Gemini can repeat
a call under a new ID. A repeat with the same name and arguments, while the first
runs or right after its result without new user input, gets the stored answer and
is not executed again. GPT-Live keeps
its tool correlation across provider generations. Cancellation before the
handler records `cancelled`. Cancellation after the handler starts records
`unknown` and suppresses the response. Accepted agent tasks keep their own
lifecycle.

The adapter batches context in order at an observed pause. A spoken batch is
queued behind the current answer, and after a new connection it first waits until
the browser has played the ready tone, at most four seconds. Silent context goes
as silent input. `live.injectSent` records that the input was handed to the page.
Gemini sends no acknowledgement, so this send accepts the delivery attempt for the
model. Open approvals remain available through the task status tools and the web
interface.

### Tool result delivery

GPT-Live and Gemini Live record where each tool result went as
`live.toolResultDelivery` in the event log. It has `callId` (the call ID of the
provider), `resultId` (the ID of the result envelope: the `call_` ID,
`pending:<callId>` for the placeholder of a call that still runs, or
`approval:<call_ ID>` for the receipt of a call that waits for approval),
`providerGen` (the generation that asked for the result) and `outcome`. It never holds content,
and it is recorded also for a replaced session and after the call has ended.

| `outcome` | GPT-Live                                     | Gemini Live                                               |
| --------- | -------------------------------------------- | --------------------------------------------------------- |
| `held`    | Waits for the control connection             | Waits for the next peer                                   |
| `offered` | Not used                                     | The server handed it to the page                          |
| `sent`    | The server sent it on the control connection | The page sent it on the data channel                      |
| `dropped` | It will not be sent                          | It will not be sent, or the page reported that it did not |

No outcome says that the model took the result. A missing record proves nothing:
for Gemini Live, a page that does not report leaves `offered` as the last one. A
record that cannot be written changes nothing about the delivery.

### Forwarded data channel

The server creates the Gemini interaction with its API key and exchanges the SDP
(`POST /v1beta/interactions`, then `…/{id}:webrtc`), so no key or token reaches
the browser. `rtc.offer_requested` then carries `channel`: the label, a
connection number, the text that marks an interrupted and a resumed answer and a
farewell message. The page opens that channel, listens on the channel Google
opens with the same label too, and sends every message as a `provider_event`
control with `clientGen`, `providerGen`, the connection number and the unchanged
data. A long message is split, with `more` set on all but the last part. The
server accepts the control only from the client that holds the call, for the
current generations and connection, and ignores event types it does not handle. A
function call must name an offered tool and carry an object as arguments, and it
passes the same validation, hooks and approvals as any other call.
At the first resumed answer of a connection the page sends no microphone signal
(`replaceTrack(null)`) until that answer has been audible for 1.5 seconds, or for
4 seconds without audible sound. Speech that the page detects ends this at once,
and so does a new microphone. Capture runs on. A page with manual detection cannot
hear the user itself and holds nothing.
After an interrupted answer the page stays silent for the estimated time its rest
stays in the receive buffer. The estimate is the mean delay of the sound given out
since the last statistics sample; without it the sound returns at once.

The server answers with `rtc.command`, whose `data` the page sends unchanged.
When `data` carries a tool result, the command also has `toolResult`, and the page
answers with `tool_result_sent` (see [tool result delivery](#tool-result-delivery)).
Without `data` it only shows that the server is there, every three seconds. A
page that hears nothing for ten seconds sends the farewell and closes its peer.
The count starts again after a script pause, such as a locked screen. The page
also mutes the remote audio at an interrupted answer, without waiting for the
server, and unmutes at the next answer.

At the end of a call, the page sends the farewell and closes its peer after two
seconds at the latest. The server also cancels the interaction over a short
WebSocket connection that carries no audio, retrying every two seconds while
Google says that another client is connected. A page that was killed kept its
session for about 45 seconds in tests. A page whose scripts stand still while its
media connection stays up cannot be cancelled this way.

Google can drain a server with `interaction.requires_reconnection`. The page
then negotiates a new peer for the same interaction. A lost network or a replaced
browser creates a new interaction with restored history, and the old one is
cancelled in the background. History reaches a new interaction as silent input.
With history or a summary of it, the server adds the trusted history boundary to
the system instructions.

[Live Interactions](https://aistudio.google.com/docs/live-api/live-interactions),
checked 2026-12-24.

## Browser call diagnostics

The audio welcome optionally includes `diagnosticSessionId`. While a call runs,
`POST /v1/browser-diagnostics` accepts `BrowserDiagnosticBatch` from the browser
operator under the same origin and authentication rules as the session API.
Each batch names its original session, client generation and UUID. Retrying the
same batch is idempotent. A batch for another working folder is rejected.
Late batches after hangup or a conversation switch retain their original session.

Each batch contains at most 32 events with a browser timestamp (`at`). The session
event's `time` records server receipt. Events use the `browser.*` prefix and the
`diagnostic` source. The fixed vocabulary covers page visibility, cached and regular
page transitions, online/offline, AudioContext state, microphone track state,
earcon loading/start/completion/timeout/skip and reconnect triggers. Starting an
earcon proves scheduling, not that the user heard it. No text, audio or transcript
field is accepted.

The browser captures at most 120 events per minute and retains at most 128 queued
events in tab storage when available. It drops new events when either limit is
reached. Offline batches retry after the network returns, including after reload.
Page hiding uses `sendBeacon`, with keepalive fetch as fallback. Batches remain in
tab storage until an HTTP acknowledgment, so a beacon alone is not delivery proof.
The server accepts at most 120 events per session per receipt minute. Exceeding the server limit returns HTTP 429 with `Retry-After`, without recording
an idempotency receipt. The browser retains that batch and retries it later.
Permanent HTTP 400, 404, 409 and 413 responses discard the invalid batch so later
reports can proceed. HTTP 401, 429, server errors and network failures retain it.
After hangup, successful or permanently rejected batches continue draining, but
a transient failure waits for another network/page event rather than polling.
HTTP 429 still schedules its explicit Retry-After so the last hangup reports can
finish draining without another browser interaction. Browser termination before the browser can persist or send an event
cannot be observed by this channel.
