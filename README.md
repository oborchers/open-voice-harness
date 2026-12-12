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
access and speak. WebRTC is the default transport. Standby is enabled to save
provider costs. Set `policy = "active"` under `[profile.idle]` to disable it.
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

For remote task models, start with the [OpenRouter profile](examples/openrouter/profile.toml).
It runs the built-in tool loop without installing a local model.
The [setup guide](docs/runtime-contract.md#built-in-task-model-examples) also
describes Ollama for local inference and direct Anthropic models.

For development, install `gitleaks` and `oasdiff`, then run `bun run check`.
See the [lean test strategy](docs/test-strategy.md) and required
[release listening checklist](docs/release-listening-checklist.md).
The [neutrality evidence](docs/neutrality.md) describes the isolated process test,
the scan and their limits. See also [runtime setup and contracts](docs/runtime-contract.md),
[architecture](docs/architecture.md) and [requirements](docs/core-requirements.md).
