# Offline extensions example

This profile selects the fake live adapter. It demonstrates rules, skills,
`pre_tool`, two local MCP servers and a local ACP peer without credentials.
The peers echo input or return fixed text. They never call a model.

From the repository root, copy the example and its global declarations:

```sh
mkdir -p ~/.ovh/profiles
cp -R examples/offline ~/.ovh/profiles/offline
cp examples/offline/AGENTS.md ~/.ovh/AGENTS.md
cp examples/offline/hooks.toml ~/.ovh/hooks.toml
cp examples/offline/mcp.toml ~/.ovh/mcp.toml
```

Use a fresh configuration directory, or merge the declarations into your existing
files instead of overwriting them. Start from the copied profile directory so
that the example subprocess paths resolve there. Use an absolute path to the
checkout's `apps/cli/index.ts`, or the installed `ovh` executable:

```sh
cd ~/.ovh/profiles/offline
ovh --profile offline
```

The fake adapter does not recognize microphone speech or generate speech.
The automated [process test](../../tests/integration/neutrality.test.ts) supplies
synthetic live events to exercise the full wiring. Use the German example
profile for a real conversation.
