# Interchangeable backend contract

The interchangeable execution paths share `AgentBackend`. `schemas/runtime.json` owns every wire type. Generated types,
validators and OpenAPI remain reproducible through `bun run generate`.

## Roles

The [role glossary](architecture.md#role-glossary) defines Voice, Dispatcher,
Agent and Effect gate. Hosted Responses delegation uses the adapter’s
`responsesModel`. Client delegation requires `profile.dispatcher`. Separate
text inference uses the dispatcher when configured, or the selected Live
adapter's text model when available.
Agents are the executing backends configured in `profile.agents` and exposed
through `AgentBackend` and `agent_submit`. The Dispatcher chooses an Agent tool;
it is separate from the Agent's own model. The Effect gate owns local effects.

## Identity and persistence

| Identity                           | Owns                                                        |
| ---------------------------------- | ----------------------------------------------------------- |
| `conv_` conversation               | Durable work, role-labelled history and context projections |
| `ses_` voice session               | Voice attachment, provider generations and playback         |
| Backend reference and `backendGen` | One backend connection, never the task identity             |
| `task_` task                       | One accepted unit of work, independent of voice lifetime    |

`Session`, `Task` and `AgentSubmission` carry a required `conversationId`.
Each session maps to one conversation. The session and conversation IDs share
the same unique suffix.

`AgentTasks` writes acceptance immediately, before connection or submission.
Stored tasks carry the agent name and title. Completed, failed and cancelled
tasks also carry a finish time. Tasks and requests retain their session ownership.

`AgentSubmission.title` is optional and accepts at most 120 characters. The
runtime hands off the title stored with the task. It uses the trimmed prompt
for the title and falls back to the agent name for a blank prompt.

## Input provenance

`ProfileText` is trusted profile instruction text. `TaskText` is user or model
work text. Only the core envelope boundary constructs these brands. Agent submit
and steer accept `TaskText`. It cannot enter a live adapter as startup profile
instructions or an unlabelled injection. Tool results, outside content and
history projections continue to use `ExternalEnvelope`.

Compiler fixtures reject profile instructions passed as task prompts and task
prompts passed as profile instructions. A lint fixture rejects a forged task
brand outside the core boundary. `registerAgentTools` receives `taskText` from
bootstrap, so generated model arguments no longer become `ProfileText`.

## Delegation and selectors

`profile.live.adapters.gpt-live.delegation` accepts `responses` (the default for GPT-Live) or
`client`. Configure `profile.dispatcher` to use experimental read-only
[client delegation](client-delegation.md).

Implementation selectors such as `profile.live.adapter`, transport and agent
backend are open strings validated by registries. Security modes and effect
guarantees remain closed lists.

## Effect guarantees

| Guarantee  | Required evidence                                                                                                        |
| ---------- | ------------------------------------------------------------------------------------------------------------------------ |
| `gated`    | Every backend effect has a journal entry and passes the core gate before execution. A denied attempt produces no effect. |
| `observed` | The backend reports actual effects after execution. Reports do not establish prior authorization.                        |
| `opaque`   | OVH cannot establish complete effect visibility or enforcement.                                                          |

`AgentCapabilities.effectGuarantee` is optional. Missing means `opaque`.
`profile.minimum_effect_guarantee` defaults to `opaque`; an agent profile may
override it. Bootstrap rejects a backend below that minimum before connecting.
A stricter profile does not upgrade the backend.

ACP and external MCP session backends declare `opaque`. ACP executes tools in its own
process. OVH passes through permission requests and keeps some tool details for
those requests, but does not publish a complete stream of effects. Requests
cannot prove that every tool waited for OVH. External MCP session control only
observes task state, results and supplied notifications. Neither path establishes
a complete effect audit. The fake also declares `opaque` and executes no work.
The built-in backend declares `gated` through the task gate described below. No shipped backend claims `observed`.

`maxConcurrentTasks` is optional. ACP pools declare the configured per-agent
limit, with zero meaning unlimited. Each process runs one task at a time.
The runtime process-count limit is shared across agents.

## Operation idempotency

Submit carries an `idempotencyKey` scoped to the backend and operation.
Current adapters provide connection-local submit deduplication. The core's
durable acceptance key and provider call journal are separate guarantees.
Cancellation returns `requested`. Only observed termination establishes
`cancelled`.

## Shared effect gate

`EffectGate` in core owns provider-call correlation, `ToolCalls`, argument
validation, `pre_tool` authorization, execution and result commit. Bootstrap
constructs it once per session at tool dispatch startup, which retains the existing
startup interruption recovery. The tool dispatch code parses provider arguments and
submits results only to the current provider generation.

The sequence remains prepare journal, mark running, validate arguments, run
hooks, execute once, persist result, then deliver to a current caller generation.
Both cancellation epochs and the checks after hooks and handlers now live in
core's private `EffectExecution`. The runtime tool facade forwards invoke,
cancel and close to that same gate. A crash or interrupted effect remains
unknown and never causes an automatic retry.

`Tools` retains registration, provider schema validation and compiled argument
validators. Its raw handler lookup requires the gate's unique-symbol permit.
Only the private factory in `tool-call/effect-gate.ts` constructs that permit. The
`effects-via-gate` dependency rule restricts the executor module and port;
compiler and cast-lint fixtures reject bypasses. Bootstrap injects the registry
and platform hook port without adding core imports from server or platform.

Installed direct agent MCP invocations also use the gate, with no provider call
ID and with the separate background cancellation epoch. They retain their
existing envelope and hooks, but gain no durable call journal or exactly-once
guarantee. Standalone MCP clients and hosted provider search retain their
existing paths and guarantees. Native tools within external agents remain
outside this local gate. The recovery matrix and unchanged tool dispatch tests
cover the relocation's behavior. The direct core gate test also proves the full
sequence and interruption during a pending hook without an effect.

## Credentials and platform boundary

`profile.credentials` maps names used by HTTP tools to `{store, name}` references.
Live adapters, dispatcher, summary and external search each resolve only their
own declared slots. References use `secret:<name>` or `env:<name>`. The server
resolves them lazily through the selected `SecretStore`. See [provider secret references](runtime-contract.md#provider-secret-references).
Existing runtime credentials keep their owning stores. Raw values do not belong in
profiles or effective configuration.

`platform/boundary` checks the AST of `packages/*/src/**/*.ts`, excluding
`packages/server/src/platform` and generated files. It rejects `process.platform`,
computed platform access, `os.platform()` including imported aliases, fixed
shell names and shell-path suffixes, operating-system directory roots, home paths,
Windows drive or backslash paths and complete template literals. Runtime imports
remain separately restricted by lint and the dependency graph.

The baseline has zero operating-system implementation violations and an empty
`scripts/platform-allowlist.json`. The rule distinguishes operating-system roots
such as `/tmp`, `/usr` and `/etc` from HTTP routes such as `/v1/x`. It checks every
static template part and their concatenation, including suffixes after dynamic
expressions. The baseline count cannot grow. A mismatched count or stale entry
also fails. No platform code moved. This guardrail establishes source placement,
not Windows runtime compatibility. Process, filesystem and distribution behavior
still need Windows acceptance.

## Conformance template and evidence limits

`tests/conformance/backend.ts` runs the same suite against the scripted ACP and
external MCP peers. A probe must expose peer-side submission counts, connection,
loss after receipt and restoration through a new adapter instance. The suite
checks acceptance identity, submit retry deduplication, requested cancellation,
unknown recovery and no automatic repeat after loss. These are deterministic
loss simulations. The existing recovery matrix separately covers real process
kills after local and outbound MCP effects.

A backend claiming `observed` must supply an independent effect probe. A `gated`
claim additionally requires pre-effect journal and authorization evidence and a
denied attempt with zero effects. `tests/conformance/guarantees.ts` rejects claims
above that evidence. The negative guarantee fixture advertises `gated` while
reporting effects without prior journal or authorization.

A future optional operations implementation also runs
`assertMutationRetries` from `tests/conformance/operations.ts`. Its counters
measure remote mutations, separately for steer, cancel and answer, across two
calls with the same keys. Add payload-conflict cases and a real crash checkpoint
for every claimed durable operation. The template's sensitivity test proves
that duplicate mutations fail. Existing unsupported operations are not presented
as conforming durable implementations.

Run `bun run check` for schema reproduction, fixtures, isolated tests, the
recovery matrix, native distribution smoke and the existing supply-chain gates.
No paid services, new CI workflows or model evaluations are required.

## Single-step model providers

`ModelProvider.turn(ModelTurn, AbortSignal)` returns a generated `ModelStep`.
The task remains `TaskText`, profile instructions remain `ProfileText`, and
prior tool results remain `ExternalEnvelope`. Exchanges contain one result per
call, in call order. The adapter serializes each result with its external marker
and source. It discards reasoning and provider tool-call identities. History
uses deterministic OVH exchange/index identities, including for providers that
return empty or duplicate IDs. Actual effect identity belongs to the task gate.

`sdkModelProvider` in `@ovh/live` registers `anthropic`, `openai`, and
`openai-compatible`. The latter requires an explicit `base_url` and supports
unauthenticated local endpoints. Anthropic and OpenAI require an explicit
credential source. `platform/model.modelAccess` resolves `secret:` and `env:`
references through the existing secret store. SDK environment fallback is never
used. Adapter errors must not be presented as spoken output without the caller's
normal error boundary.

The Vercel AI SDK translates model requests and responses. Tools have no
`execute` callback or SDK approval policy. A one-step stop condition gives OVH
control of the tool loop. AbortSignal covers the HTTP response body. Invalid
argument JSON and non-object arguments reject the step. The effect gate still
validates arguments against the original schema. Usage is optional when a
compatible server omits it. `finish: limit` preserves output-limit evidence.
A stream must finish before OVH can execute its tool calls.

OpenAI uses Responses by default, following [OpenAI's migration guide][text-api].
Choose `api = "chat-completions"` to use Chat Completions. The
`openai-compatible` adapter defaults to Chat Completions. Both model
configurations accept `stream = false` for a single response body. Set model
generation values in the shared model config. The
[capability matrix](live-capabilities.md#text-inference) maps them to endpoints.

[text-api]: https://developers.openai.com/api/docs/guides/migrate-to-responses

The tool registry now retains canonical JSON Schema object roots, validated by
Ajv, with optional properties and patterns intact. `Tools.modelDefinitions()`
projects this catalog, and `modelTools` passes it unchanged to each SDK adapter.
GPT-Live and Gemini Live also take this catalog. Own tools require only the
fields that every call needs, and a `null` for another field counts as left out.
`Tools.definitions()` serves the other Live paths, such as GPT-Live with
`functionStrict = true`. It passes own tools as written, and applies the
conservative `providerSchema` projection to MCP and HTTP tools, which keeps
unsupported ones unavailable there. The OpenAI adapter alone adds the strict
form. MCP discovery retains those canonical routes but returns the existing
Live projection and diagnostics. The byte golden in `tests/fixtures/live-catalog.json`
was captured before this change and covers builtins plus discovered MCP tools.

This increment adds no execution loop. A backend must freeze its allowed catalog,
assign task call IDs, enforce budgets and execute exclusively through EffectGate.
The native adapter probe compiles deferred imports and exercises all three SDKs
outside the checkout with no Bun on PATH and global network APIs disabled. The
ordinary distribution smoke remains part of `bun run check`.

Pinned SDK dependencies are `ai` 7.1.4, `@ai-sdk/anthropic` 4.0.119,
`@ai-sdk/openai` 4.0.133 and `@ai-sdk/openai-compatible` 3.0.104. The lockfile
also pins gateway, provider and provider-utils. The recursive production license
inventory covers these packages. `json-schema` 0.4.0 offers
`(AFL-2.1 OR BSD-3-Clause)` and is admitted under its explicit BSD choice.

Live execution enforces that projection as well: registry lookup rejects
canonical-only definitions, and `mcp_call` cannot reach their MCP routes.
Anthropic and OpenAI always receive explicit base URLs, defaulting to their
official API origins. SDK environment variables cannot redirect credentials.
The platform validates reference kind and secret name before reading a store.

## Built-in task loop

The `builtin` backend executes directly through `ModelProvider`, without a
separate agent process. Configure `profile.agents.<name>.model` with adapter,
model, optional trusted `base_url` and a secret reference. The agent's optional
`prompt` is separate trusted instruction text, so voice routing instructions need
not enter the task model. No user task becomes profile instructions.

Every task freezes the profile-selected canonical tool catalog at acceptance.
Agent-control tools and request answers are excluded. MCP discovery, `mcp_call`
and `mcp_auth` remain available. Direct calls retain the frozen allowlist. The
stable `mcp_call` route can call newly discovered tools during the same task,
including canonical schemas the voice provider cannot project. Provider-hosted
web search remains voice-specific. The loop can use `web_fetch` and MCP search
tools. Portable web search is tracked in DR-1167 (Eigene Websuche mit austauschbaren
Such-Anbietern für die eingebaute Werkzeugschleife des Open Voice Harness bauen).
The gate still
resolves the qualified target, validates its arguments and runs hooks and approvals.

Each model step can return parallel tool calls. OVH derives effect identities
from task ID, step and index, independently of provider tool IDs. Provider tool
IDs, complete assistant messages, reasoning signatures and provider metadata
remain in the model history. All effects use `EffectGate.run`, with a durable
journal entry before execution. Denial and uncertainty remain external data.
No effect is retried automatically. Context recovery may repeat only a model
request rejected for context overflow, after actually changing its input.

The backend declares `gated`, connection-local submit deduplication, four active
tasks by default, no steering, no nested agents and no reattachment. Configure
`limits.maxConcurrentTasks` to change concurrency. Cancellation is isolated to
the task. After a server crash, active tasks and pending effects become `unknown`.
Completed results survive. Compaction never establishes an uncertain effect's outcome.

The model's context window and maximum output come from provider metadata where
available. The OpenRouter adapter reads the exact model's public metadata and caches the
public catalog for one hour per process.
`model.context_window_tokens` and `model.max_output_tokens` provide explicit
fallbacks. Unknown context windows produce a diagnostic warning and use provider
context errors to trigger recovery. Unknown output limits leave the output size
to the provider. `model.provider_options` passes explicit SDK provider options,
including Anthropic thinking and OpenAI reasoning controls. Compatible endpoints
also support `model.reasoning_enabled`.

Context pressure uses the last reported input plus output tokens, including
cached input, separately from cumulative task usage. At 85 percent, older tool
outputs become explicit placeholders. Their original envelopes remain in the
journal. The next regular model response measures whether this helped. If
pressure persists, the same model summarizes older history with tools disabled.
Compaction sends the older exchanges as quoted text without structured tool
blocks, so providers need no tool definitions for that request. The summary is
external data. Profile instructions, the original task and the
two most recent complete exchanges stay verbatim. Later pressure can trigger
another compaction. Provider context errors follow the same recovery order.
Only unsuccessful recovery ends with `context_limit` and the last partial text.

Task status, progress events and final results carry optional `usage`: model
window, last input/output tokens, last context ratio, cumulative tokens, pruned
outputs, compactions, known cost and diagnostic warnings. Usage is an observation
of the last request, not a token estimate for freshly changed history.

There are no default step, call, cumulative token or task-duration caps. Old
`limits.maxSteps`, `maxCalls`, `maxContextChars`, `maxTokens`, `maxOutputTokens`
and `taskTimeoutMs` remain explicit opt-in budgets. A zero task timeout disables
it. `stepTimeoutMs` defaults to 30 minutes and bounds inference, never tool or
approval time. `maxCostUsd` requires known input/output token prices, from
metadata or `model.input_cost_per_token` and `model.output_cost_per_token`.
Missing required price/usage evidence fails explicitly. Compaction counts toward
budgets. An in-flight request can exceed the remaining budget before the next
check. A token budget also limits the requested output. A length-limited response
returns its partial text and never dispatches its potentially incomplete calls.

Shell calls default to ten minutes, configurable through `profile.tools.timeout_ms`
up to 24 hours. Large stdout/stderr are streamed to unique files under the file
root, or the working directory. Results include bounded previews, `outputFiles`,
byte counts and an explicit notice. Read those files in ranges. Files remain for
the user to inspect. Hooks retain their bounded output and fail-closed behavior.
MCP uses a 30-minute silence deadline by default, configurable per server.
Progress extends it. Set `timeout_ms` to zero to disable it. MCP and task-model
HTTP both disable Bun's automatic five-minute timer. Abort signals reach hooks, model HTTP, shell process groups
and MCP calls. Remote effects may still complete after cancellation, so their
outcomes remain uncertain. Voice renewal interrupts foreground calls only.

The shared conformance suite measures journal, authorization and effect evidence.
The real-process recovery test kills the server after a counted effect and before
its result commit, reopens SQLite and proves that neither submission nor effect
repeats. A second checkpoint covers completed effects. A real subprocess test
also checks provider renewal independently of task cancellation.

## Confirmed task starts

Submission acknowledges durable acceptance immediately with `startState: starting`.
The task remains `starting` until the backend returns its acceptance. Only
`startState: confirmed` with a nonblank `backendSessionId` permits `running`.
The reference is stored in task data with the backend generation. Start success
never creates a separate spoken notification. Failure uses the profile's
`agent_start_failed` text through the existing pause-priority back channel.

| Backend                                             | Confirmation                                                                   | Missing evidence and deadline                                                                                                                                                                                      |
| --------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| ACP (Claude, Codex or generic)                      | The agent creates or loads the session and the task prompt uses its valid ID   | Failure to establish the session prevents the prompt. Startup waits indefinitely unless configured with a positive deadline.                                                                                       |
| External MCP, including the example session mapping | `submit` returns `accepted` plus `sessionId` equal to the attached reference   | Bare `accepted` stays `accepted`, never `running`. It is opaque, unconfirmed acceptance and stays quiet. Failed submit, an invalid supplied ID or no acceptance by the deadline yields unknown plus a start error. |
| Built-in loop                                       | The local loop registers the task and returns its task ID as the run reference | No native session is claimed. A rejected submission cannot confirm a start.                                                                                                                                        |
| Fake                                                | Explicit deterministic run reference                                           | No real execution is claimed.                                                                                                                                                                                      |

`startTimeoutMs` configures the whole confirmation deadline. ACP defaults to
no deadline. Other backends default to 30 seconds. Adapter operation deadlines
still apply. An expired pre-submit start becomes
`failed`; a possibly delivered submission becomes `unknown`. A late response
cannot promote the expired start. No automatic retry occurs. Accepted legacy,
starting and running tasks still recover to `unknown` after a server restart.
Terminal outcomes remain durable, under the existing recovery matrix.

The external-session profile is a mapping example for a user-provided MCP wrapper. No
executable session-control wrapper ships in this repository. A configured name alone
is not remote session evidence. Existing wrappers returning only `accepted`
therefore retain opaque, unconfirmed acceptance without a false failure alarm.

ACP v1 creates the conversation with `session/new`, before `session/prompt`:
[session setup](https://agentclientprotocol.com/protocol/v1/session-setup#creating-a-session).
Codex ACP 2.13.0 and 2.14.0 both await native `thread/start` and return
`response.thread.id`, so the native ID exists before the first prompt:
[2.13.0 source](https://github.com/agentclientprotocol/codex-acp/blob/71ac83e8f1cef0ebf2d9d4187c534c8005ac2dd2/src/CodexAcpClient.ts#L1020-L1047),
[2.14.0 source](https://github.com/agentclientprotocol/codex-acp/blob/4cbb1beb6f8daf675c4b79fb79123994db70b593/src/CodexAcpClient.ts#L1083-L1110).
Claude ACP 0.117.1 allocates the ID in the adapter, passes it as the native SDK
session ID and awaits native initialization before replying:
[Claude source](https://github.com/agentclientprotocol/claude-agent-acp/blob/b8e62260816aa7dcc0840cc4b2cd2dedc758bb78/src/v1/acp-agent.ts#L11269-L11325).
This establishes session readiness, not a first model response, persisted
transcript, successful task outcome or heard speech. No paid probe is required.
