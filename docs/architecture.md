# Open Voice Harness architecture

Open Voice Harness (OVH) runs a local server that owns conversations, tools,
and agent work. The browser handles the microphone, playback, transcript and
settings. A selected voice adapter connects the conversation to a speech
provider. The server keeps durable state and can continue agent work when the
browser disconnects or the voice provider closes.

## Role glossary

| Role        | Responsibility                                                                                                                                                                          |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Voice       | Listens and speaks through the selected Live adapter.                                                                                                                                   |
| Dispatcher  | Chooses tools for the voice: GPT-Live's `responsesModel`, or Gemini Live itself.                                                                                                       |
| Text model  | Answers separate typed replies. It comes from the voice provider and uses the same credential.                                                                                          |
| Agent       | Executes a task through a configured backend. Its task model can differ from all of the above.                                                                                          |
| Effect gate | Validates and authorizes local calls. Model-generated effects use its durable call journal.                                                                                             |

## Packages and runtime flow

```mermaid
flowchart LR
  Browser <-->|"REST, events, audio control"| Server
  Browser <-->|"WebRTC media"| Provider["Voice provider"]
  Local["Local agents and scripts"] -->|"REST / MCP, loopback"| Server
  Remote["Remote OAuth clients"] -->|"Optional REST / MCP"| Server
  subgraph OVH["OVH process"]
    Server --> Core
    Core --> SQLite[("SQLite")]
    Server --> Live
    Server --> Tools
    Server --> Agents
  end
  Live <-->|"Control"| Provider
  Tools --> MCP["Configured MCP and HTTP services"]
  Agents --> Backends["Built-in and external backends"]
```

| Package               | Responsibility                                                                                                                       |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `@ovh/core`           | Configuration, durable sessions and conversations, events, effect gate, agent and message records.                                   |
| `@ovh/core/contracts` | Dependency-free ports, branded types and generated wire contracts.                                                                   |
| `@ovh/live`           | Provider definitions, selection and wire protocols.                                                                                  |
| `@ovh/tools`          | Tool catalogs, built-ins, Model Context Protocol (MCP) clients, hooks, skills and sources.                                           |
| `@ovh/agents`         | Backend implementations, agent control and task models.                                                                              |
| `@ovh/server`         | Bootstrap, HTTP and audio ingress, authentication and runtime platform APIs. Bootstrap injects ports and owns the runtime lifecycle. |
| `apps/web`            | Browser transcript, settings, audio and reconnect. State logic is separate from browser APIs and React views.                        |

`schemas/runtime.json` defines wire payloads. The repository generates validators
and types and verifies the generated files byte for byte. Packages import
through public exports. The [dependency rules](../.dependency-cruiser.cjs)
enforce the package boundaries. The server's platform layer owns SQLite,
listener and subprocess APIs. Audio and provider implementations use injected
ports.

## Core domains and storage

Core domains use a fixed rank order. Imports, including type imports, point to
lower ranks. Peers remain independent. Consumer-owned ports and composition
connect collaboration toward higher ranks. Each domain exposes `index.ts`.
Other core owners, including Store, use that entry.

Kernel owns SQLite storage primitives, transactions, the event log, replay,
cursors and idempotency. Domains own their repositories and state rules.
Store remains the public facade. Composition assembles domains, connects ports,
and runs cross-domain use cases in one shared transaction. Events publish after
commit. Conversation deletion invokes owner operations in the existing order.

The [core domain map](core-domains.md) lists ranks, modules and tables.
The executable [ownership map](../.dependency-cruiser-ownership.cjs) drives
recursive completeness, import directions, public entries and physical SQL
write checks. Both the fast check and full CI enforce these rules. Fixtures
prove rejected violations and permitted owner operations. The SQL check covers
core write targets, not record-kind ownership or SQL read direction.

## Contracts and IDs

OVH creates its own identifiers for sessions, tasks, requests, calls and
messages. Provider and backend identifiers are attributes. Conversation state
owns tasks and requests independently of the current browser or provider
connection. Generation counters fence late events and results. The event cursor
lets the client resume from its last applied event or request a new snapshot.

Profile instructions use `ProfileText`. Tool results, agent output and other
external content arrive as an `ExternalEnvelope` with provenance. Agent
submission and steering use `TaskText`. The core boundary constructs these
types. See the [runtime contract](runtime-contract.md#durability-and-generations)
and [backend contract](backend-contracts.md).

Agent backends implement the [`AgentBackend` port](../packages/core/src/contracts/ports.ts).
Built-in model loops, agents launched through Agent Client Protocol (ACP), and
configured external sessions use that contract for task control and results.
Backend capabilities and handle lifetimes determine whether OVH can recover a
task after losing its connection.

## Voice adapter contract and registry

A Live adapter handles connection lifecycle, audio and text input, external
context injection, tool results and normalized events through the
[`LiveAdapter` port](../packages/core/src/contracts/ports.ts). Its capabilities
describe audio, interruption, context, tools, idle behavior and
recovery. Unsupported operations and uncertain signals remain explicit.

The [provider definitions](../packages/live/src/registry.ts) pair a descriptor
with selection and adapter construction. The
[server registry](../packages/server/src/bootstrap/live-registry.ts) validates
provider-specific profile fields and secret slots, selects a definition, and
resolves the adapter for each call. Descriptors also drive the browser's voice
settings. The browser receives secret-slot metadata. Credential values stay
in the server.

| Adapter     | Connection                                                        | Tool path                       |
| ----------- | ----------------------------------------------------------------- | ------------------------------- |
| GPT-Live    | WebRTC.                                                           | Responses delegation.           |
| Gemini Live | WebRTC, with the data channel passed through the page.           | Native function calls.          |
| Fake        | In-process fixture. The browser keeps the call silent.            | Provider-free local tests.      |

The [checked Live capability matrix](live-capabilities.md) records provider
support, the implemented payload and limitations by model, endpoint and
transport. The [protocol matrix](protocol-capabilities.md) covers MCP and
Agent Client Protocol (ACP). The check compares capabilities with offline wire
evidence. The [release listening checklist](release-listening-checklist.md)
covers the separate acoustic and mobile evidence.

On WebRTC, the server creates the provider session and owns control. The browser
negotiates media and receives allowlisted transcript events. GPT-Live's control
runs over a server sideband. Gemini Live has none, so the page passes its data
channel to the server, which decides everything. The browser stops local playback
on interruption. Delivery records only handoff, model acceptance and interruption;
playback uncertainty stays in the transcript. See
[WebRTC signaling and browser media](runtime-contract.md#webrtc-signaling-and-browser-media).

## Tools and effects

A profile selects the tool catalog. The voice-only Quickstart uses an empty
local list and disables search. An operator can select the full local assistant
profile or enable individual tools. See [Add tools and agents](../README.md#add-tools-and-agents).

Tools declare a `read`, `write` or `unknown` effect. Reads can run in parallel
where the dispatch path supports it. Writes and unknown effects keep their
ordering. The gate validates arguments and runs configured `pre_tool` hooks
before local execution. A configured hook can require approval or deny an
operation.

The journal records a model call before execution and saves its result before
delivery. Duplicate calls can reuse the saved result. If the server can no
longer establish what an already running call did, it records `unknown` and
leaves reconciliation to the operator. A lost provider generation cannot deliver
late results into a new one.

Agent backend guarantees describe a separate boundary. `gated` covers every
effect before execution. `observed` covers reported effects after execution.
`opaque` means OVH has limited visibility or control. The built-in task loop
uses the shared effect gate. External harnesses enforce their own native
permissions. Hosted provider tools run at the provider. See
[effect guarantees](backend-contracts.md#effect-guarantees) and
[local tool hooks](runtime-contract.md#local-pre_tool-hooks).

## Security

A local Quickstart listens on loopback. A public deployment uses an HTTPS proxy
and separate browser and loopback agent listeners. Each surface checks the
credential intended for its operation.

| Identity            | Surface and authority                                                                                                                                                               |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browser operator    | OpenID Connect (OIDC) authenticates the permitted user. The session cookie and same-origin checks protect browser operations, including permission answers.                         |
| Local agent         | A sender bearer token authenticates agent REST and MCP operations on the loopback agent listener.                                                                                   |
| Remote OAuth client | OAuth grants optional access to selected REST and MCP operations. Each client registration has its own sender and job owner. Clients need a separate explicit grant to submit jobs. |

Remote OAuth is off by default. When enabled, the browser operator approves the
client through the OIDC session. The client exchanges an authorization code with
Proof Key for Code Exchange (PKCE) for short-lived access and rotating refresh
tokens. The client can act on its own messages and jobs through the exposed
operations. The browser's approval and settings routes remain operator
operations. OAuth used by OVH as an outbound MCP client belongs to that
connection and has its own grant storage.

See the runtime contract for [listener and origin policy](runtime-contract.md#separate-local-api-listener),
[remote OAuth configuration](runtime-contract.md#remote-oauth-for-rest-and-mcp)
and [tool configuration](runtime-contract.md#tool-service-4a).

## Recovery and long-running sessions

- **Browser disconnect.** The voice lease and reconnect grace period can keep a
  provider connection alive. New clients recover state through events or a
  snapshot. Background tasks and pending requests belong to the conversation.
- **Provider disconnect or expiry.** The adapter restores provider state where
  supported. Otherwise OVH opens a new provider generation with local context
  and current work state. A user cancellation is tracked separately from loss.
  The [recovery matrix](recovery-matrix.md) records the cases covered by tests.
- **Growing history.** Indexed queries select current work, and transcript and
  output reads use pages or cursors. Typed reply deltas append to output storage.
  Event retention prunes expired batches while the server runs. Inactive
  conversation runtimes are released once their work is settled.
- **Server restart.** SQLite restores conversation state and completed results.
  Uncertain effects and disconnected backends have explicit outcomes. Startup
  checks the [SQLite schema version](runtime-contract.md#sqlite-schema-version)
  before creating or using runtime tables. An older database from schema 21 on
  is upgraded in place after OVH saves a backup. One below schema 21, a newer
  one, or an unversioned one that already has tables, is rejected. OVH
  initializes an empty database.
  See [restoring data after an update](restore-after-update.md).

### Context rollover

The live context is bounded. An optional summarizer compacts conversation
context separately from tasks, questions and effect records. Older
conversation data remains available through paged APIs. See
[conversation memory](conversation-summary.md) and the
[conversation API](conversations-api.md).

## Design history and evidence

[Core requirements](core-requirements.md) records the original product and
engineering decisions. Use the capability and recovery matrices above for the
current implementation.
