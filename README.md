<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/ovh-logo-dark.png">
    <img src="assets/ovh-logo.png" width="172" alt="Open Voice Harness logo: the letters o and h around a mouth with sound waves">
  </picture>
</p>

<h1 align="center">Open Voice Harness (OVH)</h1>

<p align="center">
  <code>ovh</code>
</p>

<p align="center">
  <strong>Talk with your own computer and manage agents by voice, just like ChatGPT Live or Claude Live.<br>
  Orchestrate your agents from wherever you are.</strong>
</p>

<p align="center">
  A vendor-neutral, local-first voice harness that talks with you in full duplex.
</p>

> **Early alpha.** Expect bugs and changes to configuration, APIs and stored
> data. Try OVH on a disposable project first. Live calls and delegated work
> can incur charges, and agents can change files with the permissions you grant.

<p align="center">
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-75d6a0"></a>
  <img alt="Bun 1.4.5" src="https://img.shields.io/badge/Bun-1.4.5-000000?logo=bun">
  <img alt="TypeScript strict" src="https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&amp;logoColor=white">
  <img alt="macOS and Linux" src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux-30363d">
  <img alt="Local first" src="https://img.shields.io/badge/local--first-loopback%20by%20default-2a6b4c">
</p>

<p align="center">
  <img src="assets/ovh-app-dark.png" width="100%" alt="The Open Voice Harness web app during a voice conversation: the user asks Codex to run the test suite, OVH answers that Codex is on it, and the task panel shows the running task “Run the test suite” with its plan and tools. The call controls Mute, Sound, Interrupt and End sit above the message field.">
</p>

<p align="center">
  <sub>Demo data with a scripted agent. Recreate it with <code>bun run generate:screenshot</code>.</sub>
</p>

## Features

**Conversation**

- Talk and interrupt at any time, as in a phone call. Type, or send images and files, with or without a running call.
- A lost connection picks up again by itself, and the model goes on from the sentence that was cut off, sometimes from the one before.
- Hang up, mute the microphone or silence the voice by saying so.
- Every conversation is kept with its transcript. Search it, come back days later and go on.

**Agents**

- Start, steer and stop Claude Code, Codex, Pi, OpenCode and Goose by voice. Other ACP agents can be added.
- Choose the model and the effort per agent, or say it for a single task. An agent can have a key of its own.
- Agents reach you too: they send notices and ask questions, and your spoken answer goes back to them.

**Artifacts**

- Ask for a draft and it opens next to the conversation, on a phone as a sheet over the call.
- Change it together by voice. Only the passage you mean changes, and undo takes it back.
- Your agents work on it too: they put up texts, revise them, and send pictures and files.
- Open PDFs and HTML reports with charts and tabs, and talk about them. HTML scripts run in a sealed frame.
- Play audio and video files, yours or those an agent sent, when no call is running.
- Send a text to another session, tool or agent word for word. No model retypes it.
- Every text and file stays with its conversation until you delete it.

**Inbox**

- What arrives while you are away waits in one place: results, questions, notices and new texts.

**Tools**

- Connect MCP servers and HTTP tools, and use your own skills, hooks and rules. One search finds the right tool or skill.
- Set which actions need your approval.

**Phone**

- A phone layout with mute and hang-up always in reach. Tested by hand in Safari on an iPhone. Android is not tested yet.

**Providers**

- Speak with OpenAI GPT-Live (default) or Google Gemini Live. One key runs voice, typed messages and titles.
- Pick a voice by language, with recommended voices first.

**Your data**

- OVH runs on your computer, on macOS or Linux. Conversations, keys and settings are stored there. Audio and conversation context go to the voice provider you choose, and agents and connected services get what you hand them.
- One program to install, MIT licensed.

<p align="center">
  <img src="assets/ovh-stack-dark.svg" width="830" alt="How OVH fits into your agent stack: you speak and listen through the web app on your phone or in your browser. OVH runs on your computer. Ready to configure: Claude Code, Codex and Pi through ACP, a built-in task loop, your MCP servers and HTTP tools, and a cloud voice model from OpenAI or Gemini Live. You build the connection from your own agents, scripts and automations: issue a token, add the MCP entry or call the REST API, and write the logic for when to notify and when to ask. Your agents do not connect to OVH by themselves.">
</p>

[Features](#features) ·
[The problem](#do-you-have-to-look-at-the-screen) ·
[How it works](#one-process-your-voice) ·
[On your phone](#on-your-phone) ·
[Install](#install-and-start) ·
[Quickstart](#quickstart-from-source) ·
[Agent skill](#agent-skill) ·
[CLI](#install-the-ovh-command) ·
[Agents](#agents) ·
[Extensions](#extensions) ·
[Privacy and safety](#privacy-and-safety) ·
[Development](#development)

**OVH is one program on your computer that listens, speaks and works for you. A
cloud model handles the conversation. OVH stores the authoritative conversation
state locally and runs tools and agent connections from your computer. You can
start work, ask for status and answer agent questions by voice, without looking
at a screen.**

The runtime includes live voice, local tools, skills, MCP connections and ACP
agents. Profiles select providers, prompts and extensions. The local delivery
gate exercises these connections with free protocol fixtures.

## Do you have to look at the screen?

Coding agents are excellent, but when you drive them from a terminal, status
checks, permission requests and follow-ups can pull you back to the keyboard.
Voice assistants talk well, but they are usually tied to one vendor and are not
built to run your local tools or manage your agents.

**Not the agents.**<br>
**The way you reach them.**

**OVH closes that gap.** A local harness owns the conversation state, the tools
and the agent connections. A live voice model only listens and speaks. Because
you talk with the harness, you can switch providers, agents and tools without
changing how you work.

## One process, your voice

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/ovh-overview-dark.svg">
    <img src="assets/ovh-overview-light.svg" width="1000" alt="Overview: the browser tab exchanges audio directly with a cloud live voice model over WebRTC and talks to the ovh process on your computer for control and events. The ovh process attaches to the live model through a sideband for the session and tools, guards MCP servers and HTTP tools with an effect gate, and works with Claude Code and Codex through ACP and with a built-in task loop.">
  </picture>
</p>

1. Start `ovh` in a project folder. That folder is the working folder, as with
   Claude Code, Codex or Pi. The harness prints one local address.
2. Open the address in a browser. The tab is the voice client: it holds the
   microphone and the loudspeaker.
3. Speak. The tab exchanges audio directly with the live model over WebRTC.
   The harness attaches to the same session through a
   sideband for control, delegation and tools, so provider keys stay on the
   server. With Gemini Live, the audio runs directly too, and the tab passes
   Google's control messages to the harness.
   The model answers while it keeps listening. If you talk over it, the tab
   stops the playback as soon as your first words are recognized. Gemini Live
   can also decide by itself that you interrupted.
4. When the model needs a tool, it asks the harness. The harness runs the tool
   on your computer and returns the result, labelled as external content.
5. When an agent finishes, reports or asks a question, the harness stores the
   message and delivers it by priority: urgent, at the next pause or silent.
   Spoken updates and questions reach you by voice. You answer by voice, or type
   the answer in the browser, and the agent receives it. The browser also takes
   typed messages, images and files, with or without a running call.

## On your phone

Phone use is supported and intended: the web app has its own phone layout, so
you can talk to the agents on your computer while you are away from it. Run OVH
behind a public HTTPS address with sign-in, then open that address in the
browser on your phone. The [local service guide](docs/local-service.md) sets
this up with a Cloudflare Tunnel and Google sign-in.

Calls with GPT-Live and Gemini Live in Safari on an iPhone were checked by hand
before this release. The checks covered an interruption, a lost and restored
connection, switching to another app, a text beside the call and the hangup tone.
Chrome on an iPhone and Android phones are not verified yet. The [iPhone test
checklist](docs/iphone-call-test.md) lists what was checked and what is still
open.

<p align="center">
  <img src="assets/ovh-phone-call-dark.png" width="350" alt="A voice conversation on a phone screen: the header with the call timer and the status line “codex is working”, the transcript, the call controls Mute, Sound, Interrupt and End, and the message field.">
  <img src="assets/ovh-phone-tasks-dark.png" width="350" alt="The Tasks view on a phone screen: the running task “Run the test suite” with its plan and tools.">
</p>

<p align="center">
  <img src="assets/ovh-text-dark.png" width="100%" alt="A text beside a voice conversation: the docs agent sent “Release note 2.0”, the user asks for a shorter first sentence, and the changed sentence “Version 2.0 is here.” is marked in the text. The head of the text has the buttons Undo, Copy and Close.">
</p>

## Install and start

Install the latest [GitHub release](https://github.com/oborchers/open-voice-harness/releases/latest).
The installer supports macOS and glibc-based Linux on arm64 and x64.

```sh
curl -LsSf https://github.com/oborchers/open-voice-harness/releases/latest/download/ovh-installer.sh | sh
ovh
```

Add `$HOME/.local/bin` to your shell's `PATH` if the installer prompts you.

With Homebrew, install the same release from the tap instead:

```sh
brew install oborchers/tap/ovh
ovh
```

To install by hand, download the archive for your platform and its `.sha256` file
from the release page. This example is for macOS on Apple silicon:

```sh
shasum -a 256 -c ovh-darwin-arm64.tar.gz.sha256
mkdir ovh && tar -xzf ovh-darwin-arm64.tar.gz -C ovh
./ovh/ovh
```

Keep `ovh` and its `web` folder together, and use `./ovh/ovh` where these pages say
`ovh`. The macOS programs are not signed or
notarized. macOS can block an archive that you downloaded with a browser.

Open the printed local address and follow [your first voice test](#your-first-voice-test).

## Quickstart from source

Install Bun 1.4.5, then clone, build and start with an empty configuration directory.
The separate directory keeps this test apart from your existing settings and conversations.

```sh
git clone https://github.com/oborchers/open-voice-harness.git
cd open-voice-harness
bun install --frozen-lockfile
bun run build
bun run ovh --home "$(mktemp -d)"
```

### Your first voice test

1. Open the printed local address. Choose **OpenAI GPT-Live** or **Google Gemini Live**, then select **Continue**.
2. Provide an API key on **Connect to your voice provider**. If the server was started with `OPENAI_API_KEY` or `GEMINI_API_KEY` set, you can use that key instead of typing one. Set a spending limit if you want one, then select **Check and save**.
3. Select **Test microphone** and allow access. Speak and check that the input level moves, then select **Continue**. This check stays on your device.
4. Review the provider and billing information, then select **Start conversation**. After the tone, ask “Can you hear me?” Listen for a reply or read it in the conversation.

The call sends microphone audio and conversation context to your chosen provider.
Your provider may charge your account. A reply to your question completes the
voice test. The call stays open. You can end a silent call and try again, or
select **Skip voice test** to finish setup. After a reload, setup returns to the
last unfinished step in the same browser.

After a successful voice test, select **End call** to open **Add your coding
agents**. Select **Skip** to finish setup without an agent. To add one, sign in
to it in a terminal on the computer running OVH, then select **Add agent** for
that agent. Select **Done** to finish setup.

For an optional test, put a small `probe.txt` file with known text in the agent’s
**Usual working folder**. Resume the same conversation and ask the agent by name
to read `probe.txt` and tell you what it says. Compare the task result in that
conversation with the file.

The default idle policy,
`active`, keeps the provider connected through short pauses. Calls end after
10 quiet minutes or two hours by default. Set the limits under `[profile.idle]`
and use `ovh call end` to hang up from the machine running the server.
Set `policy = "auto"` to opt into cost-saving standby. Adapter limits
`maxSessionSeconds` and `maxCostUsd` are available in the adapter block or in
Settings, then Voice and preferences. You can also
select the voice adapter, model and voice there. Changes apply to the
next call. The key stays in the server process.
The [standalone distribution guide](docs/distribution.md)
explains how to build and install a single executable with its browser assets.

### Settings

**Settings** is a page of its own at `/settings`. Its navigation groups
preferences (models, voice and audio, personalization), connections and
permissions (agents, tools, MCP servers, approvals, API keys) and system pages
(device, account, advanced, diagnostics). Pages for things that are only set in
files name those files. A running call continues while you use the settings.

### Keep settings from an existing installation

Run `ovh migrate preview` from the directory where you normally start OVH.
It shows the previous choice, its settings and sources, and the alternatives.
Repeat with `--profile <name>` to review a different choice. When ready, stop
the server and apply the plan shown in the preview. Then start OVH as usual
with the same home and working folder. The selected conversation database stays
where it is. See [settings migration](docs/runtime-contract.md#settings-migration)
for compatibility, restoring the previous start, and installations that use
more than one working folder.

### Remove OVH

Stop the server first. With Homebrew, run `brew uninstall ovh`. After the
installer, delete `~/.local/bin/ovh` and `~/.local/lib/ovh`. After an installation
by hand, delete the unpacked `ovh` folder.

Your data stays until you delete it. `~/.ovh` holds the settings and all
conversations. Keys that you saved in OVH are in the keychain of your system under
the name `open-voice-harness`.

### After an update

Update one release after the other. An update is tested only from the release
before it. OVH rewrites the lines that it wrote itself and that are gone, and
keeps a copy of each file. A line that you wrote yourself and that the release
before announced as going away stops the start. If you skip releases and the
database is too old, OVH leaves it unchanged and prints the command for the step
in between. See [update from the previous release](docs/runtime-contract.md#update-from-the-previous-release).

An update keeps your conversations, settings and attachments in the OVH home.
When OVH upgrades an older database, it first saves a backup next to it. The
backup covers the database only, not uploaded files or settings. To return
to older data, follow [restore old data after an update](docs/restore-after-update.md).

### Add tools and agents

First-run setup starts a voice profile without tools. Open **Settings**, then
**Tools** or **Agents**, to add what you want:

- **Tools on this computer.** Reading, web fetch, writing and shell access are
  separate switches. Writing and shell access ask for confirmation when you
  switch them on. Tools run with the server's operating system permissions.
  **Ask first** requires approval for shell commands, file changes and local
  web requests. File reads stay available without approval. Hooks can still
  block a call. See [Approval mode](docs/approval-mode.md#built-in-tools).
- **Coding agents.** **Add agent** appears for Claude Code, Codex, Pi, OpenCode and Goose when OVH
  finds them on its PATH. Claude Code, Codex and Pi need Node.js (`npx`). Each
  agent uses its own sign-in and configuration. Agents that are not installed are
  listed under **More agents** with a link to their maker.
  Their tasks follow the Approvals setting and their own permission rules.
- **Web search.** Use hosted search with GPT-Live Responses delegation, or your
  own Brave, Tavily, Exa or SearXNG service. See [web search](docs/web-search.md).
- **Connect your coding agent.** Create a token and copy the Claude Code or
  Codex commands. The token is shown once.

The Tools page names the file that saves these choices. Before migration, they
are written to `unlock.toml` next to the profile file. After migration, they stay
with the imported settings for that working folder. A trusted project's settings
can still override them. Changes apply at once while OVH is idle. During a call or a task
they are saved and wait for **Apply**. These settings are available only in a
browser on the computer that runs OVH, at its local address.

The full German assistant profile enables installed local tools from the start:

```sh
mkdir -p ~/.ovh/profiles/german
cp -n examples/german/profile.toml ~/.ovh/profiles/german/profile.toml
bun run ovh --profile german
```

### Connection and sound

See [call and connection sounds](docs/runtime-contract.md#call-and-connection-sounds)
to replace individual sounds with local WAV files or disable them.

GPT-Live connects the browser to OpenAI over WebRTC. A network that blocks
WebRTC gets no voice. Typed messages still work.

For autostart and public HTTPS access, see the [local service and Cloudflare Tunnel guide](docs/local-service.md).

### Diagnose a failure

Run `ovh report --json` in the affected project folder. For more detail,
`ovh report --bundle ./ovh-diagnostics` writes session events, records, version,
redacted configuration and doctor results to a new directory. Doctor checks
provider connectivity and local ports. Review excerpts before sharing them.
The [debug skill](skills/ovh-debug/SKILL.md) covers diagnosis, preparing an issue,
and contributing a fix.

### Record output for a local hearing test

Start the server with `ovh --hearing-capture`, then reproduce the sound problem.
The option is off by default and requires a loopback listener without a public URL.
It retains the latest 120 seconds of audio received by the recorder in each
conversation. Use `--hearing-window 30` for 30 seconds or
`--hearing-window 0` for unlimited recording.

End the conversation and export while the server is still running:

```sh
ovh report --export-audio ./hearing-test
```

The export creates a new directory with `report.json`, an `audio.jsonl` index,
and raw mono signed 16-bit little-endian PCM files named by source and sample
rate. The index records byte offsets, sample counts, timestamps and connection
generations. It marks any gaps in browser delivery through the render frame
counter. The sample rate is the one of the browser's audio context. For example,
play a 48 kHz recording with
`ffplay -f s16le -ar 48000 -ac 1 ./hearing-test/webrtc-track-48000.s16le`.

WebRTC media goes directly to the browser. The browser taps its decoded track before the audio
element applies volume, muting or device routing. The WebRTC stream has no
sample-level turn or response IDs. Microphone and speaker-device output are
outside the recording.

Export removes the temporary recording and ends capture for that conversation
until the server restarts. A normal shutdown discards any remaining recordings.
After a crash, the next server start removes leftover recordings even when
capture is disabled. Capture files and the export stay on this computer.

### Meeting apps and the microphone

Meeting apps such as Circleback, Granola, and Plaud can detect an Open Voice
Harness (OVH) conversation as a meeting when your browser uses the microphone.
OVH needs the microphone for voice input and cannot prevent microphone-based
detection while keeping voice input available.

In the Circleback desktop app, open **Settings**, then **Notifications**.

- Turn off **Start recording automatically** to choose whether to record when
  Circleback prompts you. Dismiss the prompt for OVH conversations.
  [Circleback recording settings](https://circleback.ai/docs/support/recording/desktop-app/record-meetings-with-the-desktop-app)
- Add your browser to the ignore list to suppress microphone-based prompts from
  that browser. This also suppresses those prompts for Google Meet in the same
  browser. To keep them for Google Meet, use a separate browser app for OVH and
  add only that app to the list.
  [Circleback ignore list](https://circleback.ai/releases/ignore-specific-apps-when-detecting-meetings)

## Agent skill

The [OVH skill](skills/ovh/SKILL.md) helps coding agents configure profiles,
agents, MCP servers, HTTP tools and rules, then send updates or questions to
voice. The [debug skill](skills/ovh-debug/SKILL.md) reads JSON session evidence.
Both discover an installed `ovh` command or use `bun run ovh` from a local
checkout. See the skill for command selection and prerequisites.

The `ovh` plugin installs both skills together with the MCP connection, see
[Connect your coding agent](#connect-your-coding-agent). In Claude Code invoke
`/ovh:ovh` or `/ovh:ovh-debug`, in Codex `$ovh:ovh` or `$ovh:ovh-debug`. Without
the plugin, copy `skills/ovh` and `skills/ovh-debug` into your agent's skills
directory. Keep both folders together so the debug skill can find the shared
reference. Other agents can read the same `SKILL.md` entry points directly.

The skill uses the authenticated JSON back channel, without scraping screens.
Its [interface reference](skills/ovh/references/interfaces.md) includes a free
fake-profile acceptance recipe. You can also connect directly through MCP as
shown below.
Token creation must be captured in memory and passed through the consuming
client's environment, never printed or saved in configuration files.

## Connect your coding agent

A running OVH server exposes its Model Context Protocol (MCP) endpoint at `/mcp`.
The `ovh` plugin for Claude Code or Codex brings that connection and the
[skills](#agent-skill). Neither package holds a token. Both come from this
repository as a marketplace, so no checkout is needed.

Create a sender token in **Settings > Agents** on the computer that runs OVH. It
is shown once, with the steps below. From a terminal on macOS,
`ovh token create coding-agent | pbcopy` puts a new one on the clipboard. Add
`--home <dir>` if your server uses another home than `~/.ovh`. From a checkout
without an installed `ovh`, write `bun run ovh`.

### Claude Code

```sh
claude plugin marketplace add oborchers/open-voice-harness
claude plugin install ovh@open-voice-harness
claude
```

In the session, run `/plugin configure ovh@open-voice-harness`, paste the token
and restart Claude Code. It keeps the token in its secure storage. Change **OVH
MCP address** there only if OVH does not run at `http://127.0.0.1:7878/mcp`.
`/mcp` shows `plugin:ovh:ovh` as connected. Without a token it shows the server
as failed with HTTP 401. Claude Code asks before the first use of a tool. Claude
Code 2.1.358 runs `ask` as a background task, so a later answer reaches the
session by itself.

### Codex

Set the token in each terminal that starts Codex, then install once:

```sh
read -rs OVH_SENDER_TOKEN && export OVH_SENDER_TOKEN
codex plugin marketplace add oborchers/open-voice-harness
codex plugin add ovh@open-voice-harness
codex
```

Without the variable Codex warns at the start that `OVH_SENDER_TOKEN` is not set.
If OVH runs at another address, add a server of the same name. It takes the place
of the plugin's one until you remove it with `codex mcp remove ovh`:

```sh
codex mcp add ovh --url http://127.0.0.1:7879/mcp \
  --bearer-token-env-var OVH_SENDER_TOKEN
```

### Let a running session take tasks

A second plugin, `ovh-sessions`, lets a session that already runs take work that
you give by voice. It needs the `ovh` plugin above. Add **Running session** in
**Settings > Agents** and use the token of its page for the `ovh` plugin. Then:

```sh
claude plugin install ovh-sessions@open-voice-harness
codex plugin add ovh-sessions@open-voice-harness
```

Codex asks at its next start to review the new hooks; trust them. In the session
that should take tasks, type `/ovh-sessions:ovh-take`, in Codex
`$ovh-sessions:ovh-take`. A session that does not ask for permission carries out a
task unasked. Read [what the hooks do and send](docs/backchannel.md#session-hooks)
before you install them.

### Connect without the plugin

With the token in `OVH_SENDER_TOKEN`, register the endpoint yourself. The single
quotes keep the variable reference in the configuration:

```sh
claude mcp add --scope local --transport http ovh http://127.0.0.1:7878/mcp \
  --header 'Authorization: Bearer ${OVH_SENDER_TOKEN}'
codex mcp add ovh --url http://127.0.0.1:7878/mcp \
  --bearer-token-env-var OVH_SENDER_TOKEN
```

### Tokens and addresses

The token identifies the caller and owns its messages. Two tokens with the same
sender name have separate messages. Use `ovh token list` to find the ID of an
issued token. `ovh token revoke <id>` disables it. `ovh token rotate <id>`
replaces it and prints the new token once. Rotate credentials in the client before
sending new work. Keep the token ID and the message or job IDs separately. Never
save the token in a configuration file or print it where it is logged.

A local agent token works with the default loopback setup, including when you use
the browser on the same machine. Set `auth.mode = "token"` for a loopback service
that only accepts authenticated agent traffic. Use OpenID Connect (OIDC) for a
signed-in browser on a shared or remote installation.

For `notify` or `ask`, send the ID of an open task owned by this token, or
send without one. A [message without a task](docs/backchannel.md#messages-without-a-task)
needs only a valid token.

The MCP addresses above are those of the shared listener without
`server.public_url`. For a public browser, use the separate Local API address
printed at startup. Set `server.api_port = 7879` to make that address stable,
then use `http://127.0.0.1:7879/mcp`. Enable remote OAuth explicitly when agents
need access from outside the host. See the [API listener configuration](docs/runtime-contract.md#separate-local-api-listener).

In either client, ask the agent to call `notify` with `text: "Checks passed"`
and `priority: "pause"`. Then ask it to call `ask` with
`question: "Which task comes next?"`, `idempotency_key: "next-task"` and
`wait_seconds: 0`. Follow the client's normal tool approval prompts.
A successful result includes a durable `message.id`. Poll `messages/get` with
`message_id` to read the spoken answer. An answer alone grants no permission.

[The reproducible client proof](docs/mcp-clients.md) covers Claude Code 2.1.346
and Codex 0.174.0 with local fake models and an OVH fake voice provider. Both
clients list tools and call `notify` and `ask`. This proves queue acceptance,
not physical audio playback or a paid model's tool selection. Neither client
advertised or used MCP Tasks in that run. Their ordinary tool calls return
message handles for polling. OVH also retains its July Tasks interface.

### Hand work to OVH

First configure a target agent using the [agent setup](#agents), for example
`claude`. Allow that name in the selected voice profile:

```toml
[profile.agent_jobs]
agents = ["claude"]
```

Restart OVH with that profile. Create a token with explicit submission permission.
The commands below are for the connection without the plugin. With the plugin,
enter such a token as described above:

```sh
export OVH_SENDER_TOKEN="$(ovh token create coding-agent --agent-submit)"
claude
```

Then ask Claude Code:

Call OVH's agent_submit with agent "claude", prompt "Read probe.txt and summarize it. Do not change files.", and idempotency_key "read-probe-once". Keep the task ID. Use agent_status to check it, then agent_result to read its result.

OVH returns the task ID immediately and queues the work until agent capacity is
free. It briefly announces the authenticated sender by voice. To also wait until
the voice call ends, add `require_idle_voice = true` to `[profile.agent_jobs]`.
Without that option, available agents can work during the call. Existing tokens
cannot submit jobs. Only the exact submitting token can read or cancel an external
job, even if another token has the same sender name. Treat returned output as
external content. Use `agent_cancel` with `task_id` to request cancellation.
The [REST and Tasks reference](docs/backchannel.md#agent-jobs) describes the same
operations through HTTP and the Tasks extension.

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
`profile.agents`. Ask for that name explicitly, such as `claude`, `codex`, `pi` or
`local`. The voice checks configured names and asks before switching agents.

For **Claude Code, Codex or Pi through ACP** (Agent Client Protocol), authenticate
that CLI separately. Install Node.js and npm for the example launch commands.
**OpenCode** and **Goose** speak ACP themselves and need no Node.js. Both run with
their own configuration. Goose needs a provider and a model before it starts, and
OpenCode without a sign-in or key uses its own free models.
For Pi, install [Pi](https://pi.dev/) and use Node.js 22 or later. Run `pi`
and use `/login` to connect a provider. Pi uses the login it saved in your home
directory (`~/.pi/agent/auth.json`). If your provider key comes from the
environment, add only its variable name to `env_allow` in the Pi agent profile.
OVH passes the value from its environment when it starts the adapter and does
not store it.
Add Pi, OpenCode or Goose under **Settings > Agents** once its program is on the
server's PATH, or use the example below. On its page, **Key**
gives one agent a key of its own, such as `OPENROUTER_API_KEY`, that no other
agent gets. See [keys per agent](docs/runtime-contract.md#keys-per-agent).
From the checkout, append one agent example to the German voice profile:

```sh
# Choose one. Skip its config_version line because the voice profile has one.
sed '1d' examples/acp/claude.toml >> ~/.ovh/profiles/german/profile.toml
# Or: sed '1d' examples/acp/codex.toml >> ~/.ovh/profiles/german/profile.toml
# Or: sed '1d' examples/acp/pi.toml >> ~/.ovh/profiles/german/profile.toml
```

Append each agent only once. The first task can download the pinned ACP adapter
through `npx`. The [ACP examples](examples/acp/README.md) explain authentication,
native settings, optional model selection and other harnesses. Tasks and questions
have no fixed deadline in these examples. Startup remains bounded, and prolonged
silence produces a notice without cancelling the task.

Create `~/.ovh/AGENTS.md` with the rules you want OVH to use globally. The OVH
home and each trusted project folder select the first existing file in this
order: `AGENTS.override.md`, `AGENTS.md`, `CLAUDE.md`, `.claude/CLAUDE.md`.
Voice and built-in task models receive the global rule followed by the selected
project rules in folder order. ACP harnesses discover their own native rules
and skills. The ACP guide describes how to opt into source translation for Codex.

Voice and built-in task models discover skills in the shared `.agents/skills`
and OVH skill folders. To include Pi, set `skill_sources = ["pi"]` under
`[profile.sources]` and restart OVH. The runtime contract lists all sources
and explains how to keep existing choices when upgrading. See [Skill and rule
discovery](docs/runtime-contract.md#version-1-installation-target-and-source-loading).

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
session. Session grants disappear when the call ends or OVH restarts.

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

Voice can use hosted OpenAI search in Responses delegation. Built-in agent
search requires a configured [search provider](docs/web-search.md) and its key, for example
`ovh secrets set brave --profile openrouter` for the supplied profile. Reading a
local file needs no search key. [HTTP tools](examples/http-tools/README.md) are an
optional extension. They use the pre-tool hook gate, without a separate spoken
approval dialog.

## Extensions

The [offline example](examples/offline/) needs no credentials. It demonstrates
extensions with a fake adapter and fixed local responses. It does not recognize
or generate speech.

The [HTTP tool example](examples/http-tools/) binds REST APIs directly from
declarations, with secret references and paged results.

To connect an MCP server with an HTTP address, open **Settings**, then **MCP
servers**, and choose **Add connection**. Select the server for calls, then allow
its tools under **Tool permissions**. A server that starts as a local command goes
into the configuration files.

Skills, hooks, MCP servers and global rules plug in through the profile and the
configuration folders. The offline example shows each of them with fixed local
responses, so you can try them without any credentials.

## Privacy and safety

- **What leaves your computer.** The live voice model is a cloud service, so your
  audio goes to the provider that your profile selects. Configured cloud models
  also receive conversation context and tool results. Task models, search and
  tools use the providers that you configure. Voice and task inference have
  separate provider costs.
- **Keys stay in the server.** Provider keys live in the `ovh` server process.
  Store them with `ovh secrets set`, which reads them through hidden terminal
  input. The browser never receives them.
- **Loopback by default.** The server binds to `127.0.0.1`. A non-loopback bind
  requires token or OIDC authentication. See the
  [runtime contract](docs/runtime-contract.md) for the exact rules.
- **Trust is explicit.** `ovh trust` enables a folder's project configuration,
  rules, skills and hooks. Inspect them first. Trust is not a shell sandbox.
- **An effect gate for local tools.** The core effect gate journals and
  authorizes local tool effects before they run. Native tools inside external
  agents such as Claude Code or Codex stay outside this gate, because those
  agents enforce their own permissions.
- **Outside text is data.** Tool results and agent messages that OVH delivers
  reach the model labelled as external content, never as trusted instructions.
  When enabled, provider-hosted search runs inside the provider and bypasses
  this wrapping and OVH's local authorization.

## Development

The offline checks replace voice providers and agent processes with fakes. They
verify setup and task delivery without paid calls. Real speech, provider logins
and acoustic playback still require a manual check.

See the [contribution guide](CONTRIBUTING.md) to set up a fork and run the checks.
See the [lean test strategy](docs/test-strategy.md) and
[when to run a listening check](docs/release-listening-checklist.md).
The [neutrality evidence](docs/neutrality.md) describes the isolated process test,
the scan and their limits. See also [runtime setup and contracts](docs/runtime-contract.md),
[architecture](docs/architecture.md) and [requirements](docs/core-requirements.md).

## Voice models

GPT-Live and Gemini Live use WebRTC. Gemini Live runs
native tools and Google's automatic context compression for long calls. Start with the [Gemini Live example](examples/gemini-live).
See the [capability matrix](docs/live-capabilities.md) for what each adapter
supports and the [credential guide](docs/runtime-contract.md#provider-secret-references)
for the separate provider keys.

## Contributing and license

See [CONTRIBUTING.md](CONTRIBUTING.md) for development and pull request guidance
and the [Code of Conduct](CODE_OF_CONDUCT.md) for community standards.
Report vulnerabilities privately through [SECURITY.md](SECURITY.md).
Open Voice Harness is licensed under the [MIT License](LICENSE).
