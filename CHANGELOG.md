# Changelog

## Unreleased

- Agents can check voice presence through REST or MCP and limit notifications and questions to the current call.
- Voice adapters can receive back-channel messages and their handling instructions with conversation summaries disabled.

## v0.1.0

First public release of Open Voice Harness (OVH): a vendor-neutral, local-first voice harness. Talk with your computer in full duplex and manage coding agents by voice.

### Highlights

- Live voice with OpenAI GPT-Live or Google Gemini Live, over WebRTC or WebSocket.
- Coding agents through the Agent Client Protocol: Claude Code, Codex and Pi, plus a built-in task loop with the model of your choice.
- An MCP server and REST API: agents can notify you, ask you a question and read your spoken answer.
- Approvals and a local effect gate for tools, with a journal of what ran.
- Guided first-run setup in the browser.
- Diagnostics: `ovh report` and `ovh report --bundle` export a session without keys.

### Install

```sh
curl -LsSf https://github.com/oborchers/open-voice-harness/releases/latest/download/ovh-installer.sh | sh
```

Or with Homebrew: `brew install oborchers/tap/ovh`. Then run `ovh`.

Archives for macOS (Apple Silicon, Intel) and Linux (x64, arm64) come with SHA-256 files and build provenance. Verify with `gh attestation verify`, see [docs/distribution.md](https://github.com/oborchers/open-voice-harness/blob/v0.1.0/docs/distribution.md).

This is an early release. Please report problems through GitHub Issues.
