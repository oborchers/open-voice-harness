# Open Voice Harness (OVH)

A vendor-neutral, local-first voice harness: talk with your own computer in full
duplex and manage agents by voice.

The runtime includes live voice, local tools, skills, MCP connections and ACP
agents. Profiles select providers, prompts and extensions. The local delivery
gate exercises these connections with free protocol fixtures.

## Quickstart from source

Install Bun 1.4.5, then clone and build the project:

```sh
git clone https://github.com/oborchers/open-voice-harness.git
cd open-voice-harness
bun install --frozen-lockfile
bun run build
mkdir -p ~/.ovh/profiles/german
cp examples/german/profile.toml ~/.ovh/profiles/german/profile.toml
```

Set `OPENAI_API_KEY` in the server's environment using your normal credential
manager. In Bash or Zsh, you can enter it without putting it in shell history:

```sh
printf 'OpenAI API key: '
read -r -s OPENAI_API_KEY
export OPENAI_API_KEY
printf '\n'
bun run ovh --profile german
```

Open the printed loopback address in a browser. Click Start, allow microphone
access and speak. WebRTC is the default transport. The default idle policy is
`active`: the conversation stays connected during short pauses. After ten minutes
of silence without active agent work, it closes for safety. Set `policy = "auto"`
under `[profile.idle]` to opt into cost-saving standby. The voice session still
has a configurable provider-time limit, `max_session_seconds` (default 7200).
This profile uses a paid cloud voice provider. The key stays
in the server process. The [standalone distribution guide](docs/distribution.md)
explains how to build and install a single executable with its browser assets.

To select the second transport, set `transport = "websocket"` under
`[profile.live]` in the profile and restart the server. WebSocket is frozen:
bug fixes only, with no new audio features. It remains available for clients
without a browser, other language models, tests and networks without UDP.
Profiles that already select WebSocket explicitly keep using it. Profiles that
omit the transport now select WebRTC.

The [offline example](examples/offline/) needs no credentials. It demonstrates
extensions with a fake adapter and fixed local responses. It does not recognize
or generate speech.

The [HTTP tool example](examples/http-tools/) binds REST APIs directly from
declarations, with secret references and paged results.

## Agent skill

The [OVH skill](skills/ovh/SKILL.md) helps coding agents configure profiles,
agents, MCP servers, HTTP tools and rules, then send updates or questions to
voice. The [debug skill](skills/ovh-debug/SKILL.md) reads JSON session evidence.
Both require the separately installed `ovh` command.

From a local checkout, Claude Code can install both through the bundled plugin:

```text
/plugin marketplace add /absolute/path/to/open-voice-harness
/plugin install ovh@open-voice-harness
```

Invoke `/ovh:ovh` or `/ovh:ovh-debug`. This registers a local marketplace;
it does not publish the plugin to a marketplace service.

For Codex, copy `skills/ovh` and `skills/ovh-debug` into your configured skills
directory (normally `~/.codex/skills/`). Keep both folders together so the debug
skill can find the shared reference. Invoke `$ovh` or `$ovh-debug`. Other agents
can read the same `SKILL.md` entry points directly.

The skill uses the authenticated JSON back channel, without scraping screens.
Its [interface reference](skills/ovh/references/interfaces.md) includes a free
fake-profile acceptance recipe. Incoming MCP currently requires revision
`2026-07-28`; compatibility with deployed coding-agent MCP clients is not certified.
Token creation must be captured in memory and passed through the consuming
client's environment, never printed or saved in configuration files.

## Install the `ovh` command

From the built checkout, register the CLI locally:

```sh
(cd apps/cli && bun link)
export PATH="$HOME/.bun/bin:$PATH"
ovh --help
```

Keep the checkout and Bun installed. Persist the PATH entry in your shell
configuration if needed. You can now run `ovh` from the project you want to work
in. For an installation without Bun, build and extract a
[standalone archive](docs/distribution.md#install-the-command-from-a-local-archive).
Keep its `ovh` executable and `web/` directory together. Published releases and a
Homebrew tap are not required for either local installation method.

## Agents

Choose an agent before starting the server. Agent names are the table names in
`profile.agents`. Ask for that name explicitly, such as `claude`, `codex` or
`local`. The voice checks configured names and asks before switching agents.

For **Claude Code or Codex through ACP** (Agent Client Protocol), authenticate
that CLI separately. Install Node.js and npm for the example launch commands.
From the checkout, append one agent example to the German voice profile:

```sh
# Choose one. Skip its config_version line because the voice profile has one.
sed '1d' examples/acp/claude.toml >> ~/.ovh/profiles/german/profile.toml
# Or: sed '1d' examples/acp/codex.toml >> ~/.ovh/profiles/german/profile.toml
```

Append each agent only once. The first task can download the pinned ACP adapter
through `npx`. The [ACP examples](examples/acp/README.md) explain authentication,
native settings, optional model selection and other harnesses. Tasks and questions
have no fixed deadline in these examples. Startup remains bounded, and prolonged
silence produces a notice without cancelling the task.

Create `~/.ovh/AGENTS.md` with the rules you want OVH to use globally. OVH reads
only that entry point for global rules. Voice and built-in task models receive
those rules. ACP harnesses discover their own native rules and skills; source
translation into Codex is an explicit opt-in, described in the ACP guide.

Start in a disposable project folder containing a short `probe.txt`:

```sh
cd /path/to/your/project
ovh trust
ovh --profile german --open
```

`ovh trust` enables that folder's project configuration, rules, skills and hooks.
Inspect them first. Trust the exact working folder, even if its parent is trusted.
Trust is not a shell sandbox and does not change an external CLI's own permissions.
In the browser, click Start and ask: "Ask claude to read probe.txt and summarize
it in one sentence. Do not change files." Use `codex` instead if you selected it.
Ask for task status or the full result if needed. For permission requests, confirm
the concrete action, target, folder and scope: once, this task or this voice
session. Session grants disappear when the conversation ends or OVH restarts.

For the **built-in task loop through OpenRouter**, copy the complete
[OpenRouter profile](examples/openrouter/profile.toml) instead:

```sh
mkdir -p ~/.ovh/profiles/openrouter
cp examples/openrouter/profile.toml ~/.ovh/profiles/openrouter/profile.toml
ovh secrets set openai --profile openrouter
ovh secrets set openrouter --profile openrouter
cd /path/to/your/project
ovh --profile openrouter --open
```

Run the copy commands from the checkout, then start OVH in your project folder.
These commands store keys through hidden terminal input in the selected secret
store. Ask `local` to read `probe.txt`. The [task model setup guide](docs/runtime-contract.md#built-in-task-model-examples)
also covers Ollama and direct Anthropic models. Voice and task inference have
separate provider costs.

Voice uses hosted OpenAI search by default. Built-in agent search requires a
configured [search provider](docs/web-search.md) and its key, for example
`ovh secrets set brave --profile openrouter` for the supplied profile. Reading a
local file needs no search key. [HTTP tools](examples/http-tools/README.md) and
[client delegation](docs/client-delegation.md) are optional extensions. HTTP tools
use the pre-tool hook gate, without a separate spoken approval dialog. Client
delegation requires a separate dispatcher model and supports read-only work.

The offline checks replace voice providers and agent processes with fakes. They
verify setup and task delivery without paid calls. Real speech, provider logins
and acoustic playback still require a manual check.

For development, install `gitleaks` and `oasdiff`, then run `bun run check`.
See the [lean test strategy](docs/test-strategy.md) and required
[release listening checklist](docs/release-listening-checklist.md).
The [neutrality evidence](docs/neutrality.md) describes the isolated process test,
the scan and their limits. See also [runtime setup and contracts](docs/runtime-contract.md),
[architecture](docs/architecture.md) and [requirements](docs/core-requirements.md).

## Contributing and license

See [CONTRIBUTING.md](CONTRIBUTING.md) for development and pull request guidance
and the [Code of Conduct](CODE_OF_CONDUCT.md) for community standards.
Report vulnerabilities privately through [SECURITY.md](SECURITY.md).
Open Voice Harness is licensed under the [MIT License](LICENSE).
