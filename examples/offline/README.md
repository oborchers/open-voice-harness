# Offline extensions example

This profile selects the fake live adapter. It demonstrates rules, skills,
`pre_tool`, two local MCP servers and a local ACP peer without credentials.
The peers echo input or return fixed text. They never call a model.

From the repository root, copy the example into a temporary configuration
directory. Pass that directory to `--home` to leave `~/.ovh` untouched.

```sh
ovh_home="$(mktemp -d)"
mkdir -p "$ovh_home/profiles"
cp -R examples/offline "$ovh_home/profiles/offline"
cp examples/offline/AGENTS.md examples/offline/hooks.toml examples/offline/mcp.toml "$ovh_home/"
cd "$ovh_home/profiles/offline"
ovh --home "$ovh_home" --profile offline --port 0
```

Use an installed `ovh` command. Run it from the copied profile directory so the
subprocess paths resolve. Bun must be on PATH because the example subprocesses
call it.

The fake adapter does not recognize microphone speech or generate speech. It
has no media peer: it answers the browser with a marker instead of a session
description, and the call stays connected and silent. Typed messages work.
The automated [process test](../../tests/integration/neutrality.test.ts) supplies
synthetic live events to exercise the full wiring. Use the German example
profile for a real conversation.
