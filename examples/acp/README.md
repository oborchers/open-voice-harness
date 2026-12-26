# ACP launch profiles

Copy the chosen file's agent tables (without its `config_version` line) into an existing voice
profile, such as `~/.ovh/profiles/german/profile.toml`. Keep its live-model,
voice and spoken-string settings. Alternatively copy a complete example to
`~/.ovh/profiles/acp/profile.toml` and run `ovh --profile acp`; without live
settings this uses the offline voice adapter. The working folder is the folder
where you start OVH.

Authenticate each CLI separately before starting OVH. Claude uses its existing
Claude Code login. OVH does not forward the speech-provider key to the agent.
The pinned `npx` commands download an optional executable to npm's cache on
first use. They do not install it globally or add it to OVH's dependencies.
Node.js and npm must be on PATH for these commands.

| Example     | Command and arguments                                     | Verification                                         |
| ----------- | --------------------------------------------------------- | ---------------------------------------------------- |
| Claude Code | `npx --yes @agentclientprotocol/claude-agent-acp@0.117.1` | ACP startup passed; spoken acceptance remains manual |
| Codex       | `npx --yes @agentclientprotocol/codex-acp@2.14.0`         | ACP session startup passed on macOS                  |
| Pi          | `npx --yes pi-acp@0.0.36`                                 | Real read-only task through OVH with Pi 1.9.0        |
| OpenCode    | `opencode acp`                                            | Session startup passed with OpenCode 2.6.7 ¹         |
| Goose       | `goose acp`                                               | Session startup passed with Goose 1.64.0 ¹           |
| Gemini      | `gemini --acp`                                            | Untested                                             |
| Qwen Code   | `qwen --acp`                                              | Untested; confirm the installed CLI's flag           |

¹ Checked with a direct ACP client that starts the agent as OVH does, not with a
task through OVH.

OpenCode and Goose need no Node.js. Settings can add Claude Code, Codex, Pi,
OpenCode and Goose when their program is on the server's PATH. OVH installs none
of them and sets only what you set in OVH; the rest comes from the agent's own
configuration under your home directory. If that configuration lives under a
custom `XDG_CONFIG_HOME`, add the name to `env_allow`.

- **OpenCode.** Without a sign-in or key, tasks run on OpenCode's own free
  models. Without a `model` in its own configuration, a model that OVH sets for a
  task stays the default of your later OpenCode sessions.
- **Goose.** A session starts only with a provider and a model, also when a key
  is set. Run `goose configure`, or set `GOOSE_PROVIDER` and `GOOSE_MODEL` in
  `[profile.agents.goose.env]`. Its default mode runs tools without asking.

Windows is untested. Command resolution, PATHEXT and `.cmd` shims are handled
inside the platform layer using cross-spawn. Arguments remain separate strings.
Do not put a shell command line in `command`.

For a key that only one agent gets, declare
[`env_secrets`](../../docs/runtime-contract.md#keys-per-agent) or set it on the
agent's page in Settings.

`env_allow` adds **names only**, for example `env_allow = ["CLAUDE_CONFIG_DIR"]`
for an existing custom login directory. Values come from the parent environment
inside the platform. Unselected values are absent. `OVH_*` (including
`OVH_SECRETS_*`) and the internally generated `CODEX_CONFIG` are reserved,
case-insensitively. The base environment contains login/runtime paths, locale and
temporary-directory settings. An allowlist does not isolate files or credentials
already accessible to the CLI.

For Pi, install [Pi](https://pi.dev/) on PATH and use Node.js 22 or later.
Run `pi` and use `/login` to connect a provider. Pi uses its saved login from
`~/.pi/agent/auth.json`. For a key from the environment, start OVH with the
variable set and add only its name to `env_allow` in `[profile.agents.pi]`,
for example `env_allow = ["DEEPSEEK_API_KEY"]`.
OVH passes the value to the adapter at launch and does not store it.
The pinned [pi-acp adapter][pi-acp] launches the installed `pi` in remote
procedure call mode. Pi keeps its model, permissions and native settings.

The Pi profile supports the standard OVH task tools. Ask the voice to send a
task to `pi`, check its status, read its result or cancel it. Pi extensions
that offer a choice or confirmation appear as requests in OVH. Pi can run
its own tools directly. See the [Pi capability matrix][pi-matrix] for the
adapter's dialog and transport limits.

[pi-acp]: https://github.com/svkozak/pi-acp/tree/0f7cafcf761949d6b9a5d2d8e9a4d90a279066f1
[pi-matrix]: ../../docs/protocol-capabilities.md#pi-through-pi-acp

The Claude profile respects the CLI's normal user settings by default, including
its model, instructions, skills, hooks and MCP servers. An empty working folder
does not isolate that context. The commented alternative in `claude.toml`
deliberately selects a cheaper model and disables filesystem settings, user
hooks and inherited MCP servers. No login is copied or replaced.

`harness` is an open launcher-policy selector. The Claude example selects
`claude-code`. The Codex example selects `codex`. Omit `harness_model` to keep the launch model from the CLI settings.
Use `acpSession.model` to select an advertised model during ACP session setup. To use one model whenever OVH starts the CLI, uncomment `harness_model` in the
example. Claude receives it as `ANTHROPIC_MODEL`, which takes priority over
ordinary `settings.model`. Codex receives `harness_model` in its process-local
`CODEX_CONFIG`. For other harnesses select models through their documented
`args` or `env`. An unmapped `harness_model` fails before spawning rather than guessing
from a wrapper such as `npx`.

`env` supplies fixed non-secret strings, separately from inherited `env_allow`
names. Fixed strings override inherited names. A dedicated `harness_model` then wins
over an `env` model value. `session_meta` supplies optional vendor metadata for
ACP `session/new._meta`; OVH adds none by default. Names and values are validated
recursively to reject reserved names, credential fields and common key formats.
Use each CLI's existing credential store or explicitly inherited credential
names, never a literal key in these fields. Vendor options retain vendor
semantics. For example, a native budget may stop only after a response and
cannot cap that response's cost in advance.

`acp` is vendor-neutral. Each CLI discovers its native instructions and skills
in its working folder and own configuration. OVH source translation requires `translate_sources = true` on a compatible
Codex agent. Without that opt-in, `rules` and `skills` selections do not replace
native discovery. Both selectors send
selected MCP declarations in `session/new`. Neither selector edits CLI settings.
The Codex launch policy uses `CODEX_CONFIG` for workspace trust, an explicit
model override, or source translation. See
[agent working folders and permissions](../../docs/runtime-contract.md#agent-control)
for the trust and file access rules. Other agents receive no Codex settings.

The only supported `effect_guarantee` is `opaque`, which is also the default.
ACP permissions pass through the agent's real options. OVH never chooses an
allow option automatically. Expiry or cancellation returns `cancelled`.
Agents may execute native tools without asking OVH. Permissions do not establish
complete effect visibility or enforcement.

Tasks and questions have no fixed deadline by default. `operationTimeoutMs`
(task duration, including answers) and `requestTimeoutMs` (question duration)
are optional limits. Startup also has no deadline by default. A positive
`startTimeoutMs` bounds startup from admission. The default
two-hour silence guard warns without cancelling; it pauses during questions.

Each task gets a fresh process, started only when a slot is available. The
following optional settings show the defaults:

```toml
[profile]
agent_process_limit = 4

[profile.agents.claude]
backend = "acp"
# Keep command, args and harness from claude.toml.
maxConcurrentTasks = 2
queueLimit = 0
```

The runtime limit covers direct ACP children across all named profiles.
Starting and exiting children count until their stdio closes. CLI descendants
use the same process group. Four processes and two per profile are moderate
defaults for local memory and CPU. Tune them to the CLI workload.
Set either active limit to `0` only when you want to disable that protection.
A positive `queueLimit` sets the number of waiting tasks per profile.

The agent's default settings apply when the profile omits them. To select
advertised session settings, add an `acpSession` section to the agent profile:

```toml
[profile.agents.claude.acpSession]
model = "advertised-model-id"
mode = "advertised-mode-id"

[profile.agents.claude.acpSession.options]
advertised_option_id = "advertised-value"
```

Set `resume_task_id` on `agent_submit` to continue a previous task's ACP
session with a new prompt. Read `status` with `view = "acp"` to get its
settings catalog, content blocks, and complete activity. See
[the protocol matrix](../../docs/protocol-capabilities.md#agent-client-protocol-acp-v1).

When either active limit is reached, tasks wait in acceptance order among
eligible profiles. Status says `queued` and supplies the `agent_queued` template.
A queued task starts automatically when a slot opens and can be cancelled
without spawning. A full configured queue fails with `rejectionCode: queue_capacity`.
A lost or restarted task, including queued work, becomes `unknown` and is never
automatically resubmitted. See [parallel acceptance](../../docs/acp-acceptance.md).

Manual spoken acceptance, to run after installing the change:

1. Copy the `[profile.agents.claude]` section of `claude.toml` into the German
   voice profile at `~/.ovh/profiles/german/profile.toml`.
2. Leave `# harness_model = "claude-haiku-5-5"` commented to use the normal Claude
   model. Uncomment it only if you want OVH to choose Haiku. Keep the optional
   isolation blocks commented for the standard-settings test.
3. Start `ovh --profile german` in a disposable folder containing a short
   `probe.txt`. Connect the voice client and say: “Bitte beauftrage Claude,
   probe.txt zu lesen und den Inhalt in einem Satz zusammenzufassen. Verändere
   keine Dateien.”
4. Check that Claude's summary returns by voice. Decline any unexpected
   permission request, then end the voice session.

See [the evidence and limits](../../docs/acp-acceptance.md).
