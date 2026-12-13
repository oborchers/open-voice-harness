# Open Voice Harness: core requirements (draft v0)

Status: draft for owner review, 2026-12-10. Based on a hands-on test and a local proof of concept.

## Purpose

OVH is a full-duplex voice harness that runs locally on a user's computer or as one instance per user or call on a server. It works like a coding harness (Claude Code, Codex) that is operated by voice, and it acts as a voice orchestrator for multi-agent systems: it starts its own agents, steers agents that already run elsewhere, and lets those agents report back by voice.

Central premise: OVH is 100% usable without a screen. Every interaction works by voice alone; the web page is only the voice client (start, microphone, speaker, reconnect) and an optional configuration view. Screen use happens only on the user's explicit request (for example "show me the image in Preview").

The core stays minimal. Generic interfaces, not a large feature set. Applications such as a personal assistant are configurations and tools on top of the core, not part of it.

## Core requirements

### R1 Full duplex is mandatory

- The voice session is full duplex: the model listens while it speaks, and the user can interrupt at any time.
- First live adapter: OpenAI GPT-Live 1.1 (full duplex; the API offers German voices nuri, juni and flitz). Tool work on GPT-Live runs through its delegation mechanism (client or Responses delegation), not through Realtime-style function calls, so the harness implements tools as a delegated tool service. Not yet tested on 1.1.
- Further live adapters (gpt-realtime, Gemini Live, Grok Voice, Nova Sonic) plug into the same adapter interface later. One adapter done well beats five done halfway.

### R2 One voice client per harness instance

- A harness instance serves exactly one voice session with one voice client (browser, app, phone).
- Scale is achieved by running more instances (one per user or per call), not by multiplexing sessions inside one instance.

### R3 Many agents can report into the one session (back channel)

- The core ships a back-channel MCP server. Any agent can use it to inform the user, report progress and deliver results by voice.
- It implements the MCP Tasks extension (revision 2026-07-28: `tasks/get`, `tasks/update`, notifications via `subscriptions/listen`), so work handed out by voice can be tracked and its results return into the conversation.
- Messages go through a durable queue. Nothing is lost during a running answer, a reconnect or a restart.
- Delivery priorities: spoken (interrupt now, or at the next pause) and silent context. A spoken message counts as delivered only after it was actually played, as reported by the harness's own audio player (GPT-Live's WebSocket gives no audio-end signal, so the receipt cannot come from the model); a silent message counts as delivered once the model accepted it as context. Rate limits per sender.
- Messages from agents are material, not instructions. They are injected as marked quotes with sender and time, and they never trigger effectful tools on their own.
- The voice client connection and the agent back channel are separate paths. Agents never need the voice client's connection.

### R4 Two kinds of agent backends behind one interface

- Own agents: the harness starts and manages agents itself (for example Claude Code or Codex via ACP). Required because not every user runs a session manager.
- External sessions: the harness steers agents that already run elsewhere (for example sessions in a terminal multiplexer with a generic MCP bridge), through tools.
- Both implement the same backend interface: hand out work, read status, cancel, receive results through R3.

### R5 Prompts per model without code changes

- The system prompt, persona and language rules are defined per model (and per voice) as files or profiles. Changing them needs no code change.
- The core ships no hard-coded prompts or fixed spoken strings in any language that the user cannot replace.

### R6 Tools and extensions through MCP

- The live model gets tools from MCP servers (stdio and Streamable HTTP, including servers that require OAuth).
- Tool sets are curated per profile, because live models degrade with too many tools.
- Skills and instructions are read from files and composed into the per-model prompt (R5). Full connectivity to the instruction and capability sources of coding harnesses, including import of existing configurations and hand-over to own agents, is R9.

### R7 Approvals: pass-through, policy as extension

- The core relays backend permissions and can retain explicitly chosen, bounded approval scopes in memory. It never grants permanent or blanket approval. When a backend asks for permission (ACP `session/request_permission`, Codex App Server approval requests, DeepSeek Harness `approval/request`), the harness announces the request with its ID and options, and the voice model returns the user's chosen option through a tool.
- Stricter policies (for example binding an answer to a content revision with read-back) are extensions or hooks, as Pi and DeepSeek Harness leave such policy to extensions.
- No speech-only gate in v0.1 (owner decision 2026-12-10). Instead, everything that is not the user's own speech (back-channel messages, tool results, web content, file contents, agent output) is sent to the model in one labelled external-content envelope with source and time, and is logged. An interception point before effectful tools stays, so a gate can be added later as an extension (see `docs/architecture.md`).

### R8 Local first, server ready

- Runs on a laptop with models reached through cloud APIs; no local model hosting required.
- The same core runs as a per-call instance on a server.
- Local endpoints bind to loopback and validate Host and Origin.

### R9 Full connectivity

Owner statement: full connectivity is essential, that is, the hand-over of MCP servers, skills, agent files and similar sources. R9 is placed after R8 so that R1 to R8 keep their numbers. Statements marked "proposal" are not established by the research files; they are design decisions for OVH.

- **Same sources as coding harnesses.** The harness reads and composes the instruction and capability sources that coding harnesses already use, instead of defining its own parallel formats: instruction files, Agent Skills and MCP server configurations. The composed result feeds the per-model prompt (R5) and the tool set (R6).
- **Instruction files (proposal).** The harness reads `AGENTS.md` and `CLAUDE.md` style files at global and project level, with a documented precedence modelled on Codex (nearest trusted project file over the selected profile over the user's global files). The research does not document how Codex or Claude Code discover or merge these files; it only establishes that `AGENTS.md` is a hosted project of the Agentic AI Foundation and that the Claude Agent SDK loads user and project settings by default, with `settingSources` able to exclude locations. The precedence model to copy is Codex's documented configuration order: command line, trusted project configuration, selected profile, user configuration, cloud-managed defaults, system configuration, built-ins; the nearest project file wins among trusted ancestors; managed requirements constrain values independently of defaults. Instruction files are trusted configuration of the user, not outside text; messages from agents stay material (R3).
- **Agent Skills with progressive disclosure.** A skill is a directory with `SKILL.md` (frontmatter `name` and `description`, Markdown body) and optional `scripts/`, `references/`, `assets/`. Loading has three stages: metadata for discovery, full instructions on activation, referenced resources on demand. Because live models have small budgets, the live model's prompt carries only names and descriptions (proposal: plus one tool that loads a skill body on demand). The Agent Skills guidance states that a live model does not need filesystem access for this pattern; it names roughly 50 to 100 tokens per catalog entry and under 5,000 tokens per activated body as guidance, not protocol limits. Codex sets its catalog budget to 2% of the context window, or 8,000 characters when the window is unknown, and shortens or drops entries above it; it discovers repository skills in `.agents/skills` along the path to the repository root. Claude Code loads a skill body only when it is used, and the Claude Agent SDK restricts skills through `settingSources` and a `skills` option (`"all"`, a list or empty). The budget for the live model is configurable per profile (proposal); this research did not benchmark a reliable catalog size. A skill gives instructions, never authority: loading it does not permit any action.
- **MCP server configurations.** Supported: stdio and Streamable HTTP, with OAuth for HTTP servers. For stdio, credentials come from the environment; the OAuth flow applies to HTTP transports only. Existing formats in the research: Codex keeps servers in `~/.codex/config.toml` and trusted project `.codex/config.toml`, managed with `codex mcp add`, `list` and `login`; the Claude Agent SDK accepts stdio, HTTP (`type: "http"`) and SDK-defined servers, names tools `mcp__<server>__<tool>`, does no interactive OAuth and reports `needs-auth` per server; Pi reads user and project MCP configuration with OAuth; OpenCode documents MCP in its configuration; Qwen Audio Agent reads frontend MCP servers from a JSON file named by `QWEN_AUDIO_FRONTEND_MCP_CONFIG`.
- **Import instead of redefinition (proposal).** The harness can read the MCP server lists of existing Claude Code, Codex and OpenCode configurations, read-only, and map them to one internal server list. The user does not enter a server twice. The research documents the Codex file format; it does not document the Claude Code or OpenCode file layouts (see open questions). OAuth grants and tokens stay in the store that owns them; the harness never copies secrets.
- **Bridge to the live model.** Descriptors are discovered with `tools/list`, filtered, converted to the provider's function declarations and called with `tools/call`. The harness keeps a stable mapping from the exposed function name to server, tool and schema revision, and marks a tool unavailable when the provider cannot express its schema instead of dropping arguments silently.
- **Per-profile curation.** A profile selects which imported servers, skills and instruction files the live model sees (see R5, R6). Codex has the same idea in its selected profile layer; DeepSeek Harness composes ordered bundles and patch layers into profiles. Live models degrade with too many tools, so the default profile exposes a small curated set.
- **Own agents (R4) get the same sources.** Agents started by the harness receive the same MCP servers, skills and instruction files, so behaviour is consistent between voice and text. Established mechanisms: ACP session creation can carry optional stdio and HTTP MCP declarations in DeepSeek Harness; the OpenCode ACP entrypoint accepts client-supplied MCP connections; Goose passes configured extensions through to ACP agents as MCP servers. Skills cannot be registered programmatically in the Claude Agent SDK, only discovered from the filesystem, so for Claude the harness exposes skills through discoverable directories and `settingSources` (proposal). Qwen Audio Agent already does a similar thing: at every start it re-installs the skills listed in `~/.agents/.skill-lock.json` into the backend's global skill folder. Instruction files for own agents follow each backend's own discovery (proposal).
- **One owner per side effect.** The same MCP server may be offered to the voice model and to an own agent, but one task must not trigger the same side effect through both paths. External sessions (R4) keep their own configuration; the harness does not rewrite it.
- **Trust differs by kind.** Skills and instruction files are declarative content; hooks and MCP servers execute code or reach services. Bundling them does not make their trust equal. Imported executable sources are shown to the user before first use (proposal).
- **Acceptance checks (proposal).** A session discovers two skills while loading only the selected body; two servers with the same tool name route to the correct server; a schema the provider cannot express yields an explicit "unavailable" instead of silent loss of arguments; an own agent started from the same profile sees the same servers as the voice model.

## Architecture principles derived from coding harnesses

Each principle is a pattern that appears in more than one harness or protocol in the research, followed by the evidence and its meaning for OVH.

- **Separate the agent loop from the client through a protocol.** Evidence: Codex App Server is a long-lived process that rich clients reach over bidirectional JSON-RPC, with Codex Core as the loop; OpenCode V2 splits server, network client and embedded SDK; Pi offers RPC over a long-lived subprocess; the Claude Agent SDK drives a `claude` subprocess. For OVH: the voice side is a client of backend loops through the backend interface (R4) and never parses terminal screens.
- **Report work as typed events with identities.** Evidence: Codex uses threads, turns and items with `turn/started`, `item/started`, `item/completed` and `turn/completed`, and terminal status must be inspected; the Claude event stream carries init, assistant, tool result and a result with status; AG-UI defines run, message, tool and state events. For OVH: one small common event model with task identifier, source, timestamp, correlation and terminal state; raw provider events are kept for diagnosis; speech is generated from a curated view.
- **Evaluate permissions in a fixed order outside the model.** Evidence: Claude evaluates hooks, deny rules, ask rules, permission mode, allow rules, then `canUseTool`, and deny rules hold even in `bypassPermissions`; Codex approval requests carry `accept`, `acceptForSession`, `decline` and `cancel` bound to thread, turn and item; Managed Agents policies `always_allow`, `always_ask`, `auto`. For OVH: the core passes backend permission requests through (R7); the backend keeps its own evaluation order, and stricter ordering or policy belongs in an extension.
- **Keep sandbox, approval policy and authentication as separate layers.** Evidence: in Codex, setting approval policy to `never` does not widen the sandbox, and transport authentication, account login, sandbox and approval decisions sit on different interfaces; Pi has no built-in restriction and runs with the launching process's permissions. For OVH: an approval never expands a backend's sandbox, each adapter declares which restrictions it enforces, and OVH does not weaken its approval rules to fit a backend, for example Goose's live voice requirement of Autonomous mode.
- **Make sessions resumable, and keep task identity apart from session identity.** Evidence: Codex has `thread/start`, `thread/resume`, `thread/fork` and a read operation that does not subscribe; Claude offers resume, continue and fork and stresses that sessions store conversation, not filesystem state; OpenCode event subscriptions have no replay. For OVH: the harness issues its own task identifier, stores the backend session as an attribute, and reconciles backend state after a reconnect before it announces anything.
- **Offer hooks at lifecycle points.** Evidence: Claude hooks cover `PreToolUse`, `PostToolUse`, `UserPromptSubmit`, `Stop`, subagent and compaction events, and a matcher on `Write|Edit` cannot block writes through `Bash`; the AmphionLive Codex plugin uses seven hooks and a Stop hook to keep the voice session alive; Pi separates `agent_end` from `agent_settled`. For OVH (proposal): a few lifecycle hooks around the voice turn, before an effectful tool and after a task result; hooks observe and intercept, but the final gate stays in the core because a matcher can miss a path.
- **Package extensions as bundles, and label their trust.** Evidence: a Claude plugin bundles skills, agents, hooks and MCP servers; OpenCode plugins add tools, hooks, integrations, commands and agents; Pi extensions run in process with full permissions; Gemini CLI extensions package prompts, MCP servers, hooks and skills. For OVH: R9 content travels as profile bundles, in-process extensions are labelled trusted code, and a marketplace is not a first milestone.
- **Layer configuration: global, project, profile.** Evidence: Codex precedence from command line down to built-ins, with managed requirements as a separate constraint; Claude SDK `settingSources` for user and project locations; DeepSeek Harness profiles as ordered bundles and patch layers; Pi user and project MCP configuration. For OVH: prompts (R5), tools (R6) and R9 sources share one layering model with a documented order and a way to show the effective result.
- **Use MCP as the tool boundary, not as the control boundary.** Evidence: MCP supplies tools, resources and prompts, and MCP support alone proves neither task persistence nor control of the host's conversation; Codex removed `codex mcp-server` and sends integrations to App Server. For OVH: tools, including the back channel (R3), go through MCP; steering, cancelling and approving a backend go through the backend interface (R4), and tools offered to the voice model are kept distinct from tools offered to an own agent.
- **Use ACP as the agent boundary, with native adapters for richer control.** Evidence: Agent Client Protocol defines initialization, sessions, prompts, streamed updates, `session/request_permission` and cancellation over stdio; Gemini CLI (`gemini --acp`), Goose, Cline and DeepSeek Harness expose it, while Codex (App Server) and Claude (Agent SDK) have their own native interfaces and ACP remote transport is still being specified. For OVH: the backend interface (R4) maps to ACP where it fits and to native adapters otherwise; each adapter declares which operations it supports instead of simulating the rest.
- **Keep the core minimal and put behaviour in extensions.** Evidence: Pi is an agent core with SDK, RPC and extensions that add tools, commands and providers; DeepSeek Harness makes model adapters, tool registry, session log and agent loop replaceable plugins; the standards research proposes a core around identities, lifecycle, routing and approval validity. For OVH: this is the Purpose statement in practice; voice providers, backends, tools and presentation are replaceable and the core owns authority and state.
- **Pin versioned protocol schemas and declare capabilities.** Evidence: Codex generates TypeScript or JSON Schema bound to the executable version, and the research advises recording the executable version and not copying internal code; MCP uses dated revisions with a conformance framework, ACP labels v1 latest and v2 preview, A2A v1.0.1 is addressed as a fixed version; OpenCode V2 broke V1 integrations. For OVH: each adapter publishes its protocol revision and a capability list, OVH's own contract is versioned with canonical traces, and tests run without paid credentials.

## Out of the core

- Application logic such as numbered dialog navigation, a personal question register or personal assistant rules. These are tools and prompts of an application.
- Multiple simultaneous voice clients per instance (see R2).
- Local hosting of open models (may come later as an adapter).

## Evidence from the hands-on test and the PoC

- Qwen Audio Agent 2.2.0 provides a usable voice front end and MCP tools for the realtime voice model through frontend MCP servers and client-declared tools, but no MCP back channel, no MCP Tasks, no durable queue, and a single client connection that agents must share.
- From the PoC code analysis (Qwen at commit bd84aa7): the core prompts are replaceable through a prompt directory (`QWEN_AUDIO_AGENT_FRONTEND_PROMPT_DIR`, `server/src/core/config.mjs:499-501`, separate files for realtime and live models), and Qwen's own documentation states that frontend MCP tools are not registered for GPT-Live. Tested model: `gpt-live-1`; `gpt-live-1.1` is the proposed target and not yet tested.
- The PoC built the back channel (`ovh-voice`), the durable queue, the effect lock bound to the user's speech and the German prompt generator outside Qwen.

## Open questions

- Fork Qwen or build a lean own live client on the GPT-Live API with the PoC components (analysis in progress).
- How GPT-Live exposes the end of a user utterance for the effect lock (input transcript events without a done event).
- Which live adapters follow first after GPT-Live.
- Instruction files (R9): which formats and which precedence rules does OVH read first? The research does not document how Codex and Claude Code discover or merge `AGENTS.md` and `CLAUDE.md`; this needs a check against the tools' current documentation.
- MCP import (R9): the research documents the Codex configuration files only. The Claude Code and OpenCode MCP file layouts, and how to map their per-server options (environment, headers, tool filters) to one internal list, still need to be established.
- Skill budget for live models (R9): what catalog size, description length and load-on-demand tool keep each live model reliable? This research did not benchmark it.
- Skills for own agents (R9): the Claude Agent SDK cannot register skills programmatically. Is placing skills in discoverable directories enough, or does OVH need a per-agent allowlist?
- OAuth for imported MCP servers (R9): can OVH reuse a grant that Codex or Claude Code already holds, or must the user authorize each server again? Credentials must stay in their owning store.
- Hooks (R9 and principles): which lifecycle points does OVH expose first, and are hooks in process (trusted) or out of process?
