# Core domain map

This map assigns every production file under `packages/core/src` to one domain
or infrastructure role. Paths below are relative to that directory. Ownership
applies now, even where files remain flat. `.dependency-cruiser-ownership.cjs`
enforces the ranks and module assignments through the dependency checks.
The named migration exceptions retain the existing runtime contract and data.

## Ranks and data ownership

A domain may import another domain only at a strictly lower rank, including type
imports. Same-domain imports are allowed. Domains at the same rank remain
independent. Upward collaboration uses IDs and consumer-owned ports wired by
composition. `agent-task` and `tool-call` are separate domains at rank 5.

| Rank | Domain or role               | Responsibility and owned data                                                                                                                                                                                                                                                                                                                         |
| ---- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | kernel                       | Database connection, transactions, event log, replay, cursors, idempotency and session rows. Physical storage: `sessions`, `records`, `events`, `retention`, `idempotency`.                                                                                                                                                                           |
| 0    | contracts, generated, schema | Shared types and ports, generated validation and ordered schema steps.                                                                                                                                                                                                                                                                                |
| 1    | usage                        | Usage and costs: `usage_coverage`, `usage_evidence`, `usage_connections`.                                                                                                                                                                                                                                                                             |
| 1    | access                       | Authenticated sender and tokens: `issued_tokens`, `configured_token`, `browser_sessions`. The OAuth schema lives here; its repository stays in server platform.                                                                                                                                                                                       |
| 1    | settings                     | Configuration and idle rules.                                                                                                                                                                                                                                                                                                                         |
| 1    | diagnostics                  | Runtime failures and diagnostic events in the event log.                                                                                                                                                                                                                                                                                              |
| 2    | conversation                 | Conversation, Viewed, Selected, transcript and typed interaction: `conversations`, `selected_conversations`, `conversation_folders`, `transcript`, `model_attachments`, `live_recordings`, `conversation_entries`, `conversation_memory`, `summary_charges`, `conversation_text_models`, `conversation_text_efforts`, `typed_inputs`, `typed_output`. |
| 3    | call                         | Call, Connection, recovery and generations: `voice_state`, `conversation_calls`, `conversation_call_gaps`. Owns the meaning of generation counters in `sessions`.                                                                                                                                                                                     |
| 4    | request                      | Open requests, answers and Approval: `req_` records and `approval_modes`.                                                                                                                                                                                                                                                                             |
| 5    | agent-task                   | Agent task and Result: `task_` records, `acp_output`, `acp_output_text`, `acp_result_files`.                                                                                                                                                                                                                                                          |
| 5    | tool-call                    | Tool call, remote Model Context Protocol (MCP) tasks and effect execution: `call_` records and `hosted_results`.                                                                                                                                                                                                                                      |
| 6    | message                      | Notice, Question, Delivery attempt, standalone permission, relevance, forwarding and routing queries: `msg_` and `att_` records, `standalone_message_grants`, `transition_message_senders`, `standalone_message_policy`.                                                                                                                              |
| 7    | inbox                        | Views across conversations and read state: `inbox_hidden_notices`, `inbox_read_preferences`.                                                                                                                                                                                                                                                          |
| 8    | composition                  | Assembly, cross-domain use cases, the shared transaction and central write command. Store remains the public facade.                                                                                                                                                                                                                                  |

The `records` table stays shared physically. Ownership follows record kind and
ID prefix. Only the owner may change domain state. The generic storage API does
not grant permission to write another domain's records. Cross-domain SQL reads
must follow the same rank direction. SQL checks support ownership checks but do
not prove record ownership.

## Module ownership

Each exact filename below has one owner. The four infrastructure directory
rows include every file recursively, including declaration files. A new domain
folder inherits its domain's ownership when files move there. New files must
receive one explicit assignment. Unknown folders and overlapping assignments
fail the recursive completeness check.

| Domain or role | Modules                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| kernel         | Every file recursively in `kernel/`, plus `backend-contracts.ts`, `envelope.ts`, `event-scope.ts`, `event-versions.ts`, `json.ts`, `kernel-errors.ts`, `sqlite-schema.ts`, `validation.ts`                                                                                                                                                                                                                         |
| contracts      | Every file recursively in `contracts/`, including generated wire types.                                                                                                                                                                                                                                                                                                                                            |
| generated      | Every file recursively in `generated/`.                                                                                                                                                                                                                                                                                                                                                                            |
| schema         | Every file recursively in `migrations/`, plus `acp-result-file.ts`.                                                                                                                                                                                                                                                                                                                                                |
| usage          | `usage/index.ts`, `usage/usage-ledger.ts`, `usage/voice-measure.ts`, `usage/cost-warnings.ts`, `usage/usage-report.ts`, `usage/evidence.ts`, `usage/cost-periods.ts`, `usage/usage-cost-rows.ts`, `usage/usage-usd.ts`                                                                                                                                                                                             |
| access         | `access/index.ts`, `access/tokens.ts`, `access/sessions.ts`                                                                                                                                                                                                                                                                                                                                                        |
| settings       | `settings/index.ts`, `settings/config.ts`, `settings/idle.ts`                                                                                                                                                                                                                                                                                                                                                      |
| diagnostics    | `diagnostics/index.ts`, `diagnostics/events.ts`, `diagnostics/failures.ts`, `diagnostics/ports.d.ts`                                                                                                                                                                                                                                                                                                               |
| conversation   | `conversation/index.ts`, `conversation/conversations.ts`, `conversation/folders.ts`, `conversation/listing.ts`, `conversation/memory.ts`, `conversation/search.ts`, `conversation/text-efforts.ts`, `conversation/text-models.ts`, `conversation/titles.ts`, `conversation/transcript.ts`, `conversation/opening-title.ts`, `conversation/recordings.ts`, `conversation/window.ts`, `conversation/typed-inputs.ts` |
| call           | `call/index.ts`, `call/calls.ts`, `call/state.ts`, `call/connections.ts`                                                                                                                                                                                                                                                                                                                                           |
| request        | `request/index.ts`, `request/pending-input.ts`, `request/answers.ts`, `request/attention.ts`, `request/mode.ts`, `request/scopes.ts`, `request/recovery.ts`, `request/queries.ts`, `request/ports.d.ts`                                                                                                                                                                                                            |
| agent-task     | `agent-task/index.ts`, `agent-task/tasks.ts`, `agent-task/lifecycle.ts`, `agent-task/queries.ts`, `agent-task/output.ts`, `agent-task/attachments.ts`, `agent-task/cancellation.ts`, `agent-task/follow-up.ts`, `agent-task/presentation.ts`, `agent-task/target.ts`, `agent-task/folder.ts`, `agent-task/metadata.ts`, `agent-task/transcript.ts`, `agent-task/ports.d.ts`                                        |
| tool-call      | `tool-call/index.ts`, `tool-call/calls.ts`, `tool-call/effect-execution.ts`, `tool-call/effect-gate.ts`, `tool-call/remote-mcp.ts`, `tool-call/queries.ts`, `tool-call/transcript.ts`, `tool-call/ports.d.ts`                                                                                                                                                                                                      |
| message        | `message/access.ts`, `message/creation.ts`, `message/delivery-content.ts`, `message/delivery.ts`, `message/history.ts`, `message/identity.ts`, `message/index.ts`, `message/messages.ts`, `message/ports.d.ts`, `message/queries.ts`, `message/read.ts`, `message/receipts.ts`, `message/relevance.ts`, `message/routing.ts`, `message/validity.ts`                                                                |
| inbox          | `inbox/` (outcomes, updates, preferences, queries, rows, model reads, operator and project projections, ports)                                                                                                                                                                                                             |
| composition    | `index.ts`, `store.ts`, `store-views.ts`, `runtime-composition.ts`, `runtime-composition-ports.d.ts`, `tool-transcript.ts`, `conversation-deletion.ts`                                                                                                                                                                                                                                                             |

Request modules live in `request/`. Other domains use `request/index.ts`.
Request owns the open-request query, answer validation and replay, pending-input
lifecycle, approval modes and scopes, recovery and readiness signals.

Access, settings and diagnostics modules live in their own folders. Other domains
use each folder's `index.ts`. Diagnostics owns runtime failure recording,
diagnostic text chunks and secret audit events. Store delegates these operations
through the same public methods and shared kernel transaction.

Agent-task modules live in `agent-task/`. Other core owners use `agent-task/index.ts`.
The task facade delegates submission and backend events to `lifecycle.ts`.
`queries.ts` owns task pagination, working-task checks, pending notices and open tasks.
Store keeps its public methods and delegates these queries with their existing SQL,
indexes, ordering and transactions. Task states and result rules are unchanged.

### Changes from the usage pilot map

- Request is separate from agent-task. Both tasks and messages consume requests.
- Inbox is separate from message. It reads several domains as a view.
- `message/history.ts` belongs to message because it handles quoted messages and validity.
- `inbox/updates.ts` and `inbox/outcomes.ts` belong to inbox.
- `call/calls.ts` belongs to call, alongside `call/state.ts` and
  `call/connections.ts`. Other domains use `call/index.ts`.
- Tool-call modules live in `tool-call/`. Other core domains and composition
  use `tool-call/index.ts`. The private effect executor and permit factory keep
  their path-bound guards, including graph and recovery fixtures.
- `acp-result-file.ts` is schema infrastructure, not an agent-task module.
  Migration `migrations/008.ts` imports it. Freeze its helpers before moving
  agent-task files. Keep this path and exclude it from that move. This step
  records the decision; it does not freeze or change the helper code.

These refinements preserve the terms in [the domain model](../AGENTS.md#domain-model).
A Question remains a message linked to a request. Request owns the answer and
approval state. Message keeps message validity rules, including
`askMessageForRequest`. A shared function name does not transfer ownership.

## Ports, composition and writes

A port belongs to the domain that consumes it. Define narrow structural ports
there, rather than in shared infrastructure. For imports toward lower ranks,
a domain may use the lower domain's entry point directly. Composition binds
ports needed for collaboration toward higher ranks. Domains must not import
the Store facade, even as a type, once those dependencies are extracted.

Store retains its public methods and fields for callers. Kernel owns connection,
transaction, event publication after commit, replay, cursors and idempotency.
Composition owns cross-domain use cases. Domain repositories and rules move to
their owners. The process composition root remains server `bootstrap`.

All domain state changes use the injected central write command. It combines raw
storage, the previous record, transcript rules and inbox rules in one shared
transaction. Publish only after commit. Preserve each operation's event count,
order, references and source. Do not introduce stored events or an outbox for
internal coordination. Transcript rules remain domain rules, including empty
entry handling and the `role !== 'agent'` condition.

Remaining ownership violations also need owner commands: `message/creation.ts` creates a
request record and `message/receipts.ts` clears a task's `noticePending` flag.
Request expiration now belongs to `request/recovery.ts`. Generic record writes
must not replace owner commands.

## Named migration exceptions

These exceptions describe existing dependencies, not permission for new ones.
They grant no exception to package, layer, cycle or effect-gate rules.

### Domain imports resolved

No domain imports a higher-ranked or peer domain. This includes type imports.
The retained historical migration dependency is described below.

- Agent-task consumes `AgentTaskCollaborationPort` for linked-message validity
  and model result handoff. Composition binds `askMessageForRequest` in message
  and `markInboxRead` in inbox. The request-owned `expireUnlinkedRequests` uses
  its own `RequestMessageQueryPort` and the central write command. It preserves
  linked questions and expires the same abandoned requests during recovery.
- Message consumes `MessageModelReadPort` for model acceptance of a delivery.
  Composition resolves the exact inbox revision and marks it read within the
  existing shared transaction.
- `agent-task/transcript.ts` owns agent submission, steering and result transcripts.
  `tool-call/transcript.ts` owns tool invocation and result transcripts, including
  failed agent-tool invocations. `tool-transcript.ts` is now a composition-only
  compatibility re-export for callers of the former mixed module.
- `runtime-composition.ts` assembles the public `AgentTasks`, `Messages` and
  `MessageDelivery` constructors. Their arguments and existing public paths stay
  unchanged. `runtime-composition-ports.d.ts` retains the public message/inbox
  port intersection outside the lower-ranked message domain. Neither domain
  imports inbox ports, even as types. Store needs no additional public methods.

### Store ports and schema history

The rule `core-store-backref` allows only the core `index.ts` to import
`store.ts`. Type imports count. Fixtures reject both value and type backrefs
and allow the public index to re-export Store.

The former twelve Store imports in eleven modules now use consumer-owned
structural ports. `request/ports.d.ts`, `agent-task/ports.d.ts`,
`tool-call/ports.d.ts`, `message/ports.d.ts` and `inbox/ports.d.ts` declare only
the commands and queries used by their consumers. `envelope.ts` owns its
one-method external-input port. Store satisfies these ports structurally.
`kernel-errors.ts` owns `Conflict` and `CursorExpired`; Store and the package
index retain their public re-exports of the same classes.

Both static and fast checks run `tsconfig.core-ports.json` with
`skipLibCheck: false`. Its scope includes all core `*ports.d.ts` files recursively
and their imports, with no ambient dependency types. The invalid-port fixture proves
that an unresolved declaration type fails this check instead of becoming
`any`. Ports remain declaration files and add no runtime coverage modules.

Inbox projections take their own structural message/port objects, rather than
deriving their persistence type from `Messages['ports']['store']`.
The public `Messages.ports` object still carries the message, project-inbox
and conversation-update port intersection, assembled by composition for unchanged
external callers.
Composition now builds `store.inbox` and `store.modelHistory` directly. Inbox
and message ports consume those paths. The old `store.conversations.inbox` and
`store.conversations.modelHistory` paths remain aliases assembled by
`store-views.ts`, with the same repository instances. `Messages.ports.store`
retains those compatibility paths for external callers.

`migrations/008.ts` may import only the retained schema helper
`acp-result-file.ts` at its existing path. Keep this named dependency when
adding direction and entry rules. Check it together with the cycle rule.
A later parser change must not silently change historical migration behavior.

### Mixed responsibilities awaiting extraction

`store.ts` remains assigned to composition. It assembles `kernel/index.ts` and
repositories, delegates storage and keeps domain queries and the central write
command. Kernel owns raw record writes and the `record.changed` event. Store
then applies the existing transcript and inbox rules in the same transaction.
Call owns the connection generation changes, voice claims, voice status and
generation checks in `call/connections.ts`. Store delegates its existing methods
to that module, using the same kernel transactions, session writes and events.
Move the remaining domain queries and transcript and inbox rules to their owners
in later steps without changing the public facade.

`message/history.ts` owns `voiceHistory`, including message visibility and validity.
`message/routing.ts` owns `hasOwner` and `taskOwners`, exposed as
`store.messageRouting`. `tool-call/queries.ts` owns `hasLiveCalls`, `activeTools`,
`callByKey`, `interruptedCalls`, `calls`, `actionableCalls`, `taskCalls` and `hostedOnce`, exposed as
`store.toolCallQueries`. Their SQL predicates, indexes, bindings and ordering are unchanged. Production consumers
use these owner paths. `store-views.ts` supplies the old conversation and voice
methods as bound forwarding functions. Store keeps its tool-call query and
`hostedOnce` facades. The hosted-result claim and callback still share the same
kernel transaction. Neither conversation nor call imports the higher domains to retain these paths.

Conversation modules live in `conversation/`. Other core domains and composition
use `conversation/index.ts`. The facade delegates transcript proof and storage,
opening titles and recording checkpoints to private modules.
`conversation-deletion.ts` belongs to composition. It owns the combined `unused()`
check, cross-domain retry retirement and conversation deletion. Owner operations
remove conversation history, voice state, raw records, hosted results, events,
conversation metadata and the session in the existing order. Callers retain the
same shared transaction. `store-views.ts` binds `unused()` and `remove()` at the
existing `store.conversations` paths. No lower domain imports the deletion use case.

## Enforcement today and next steps

`.dependency-cruiser-ownership.cjs` is the single executable ownership map.
It assigns ranks, recursive folders and exact flat filenames. Direction, entry
and kernel rules consume that map. Loading the dependency-cruiser configuration
checks every file recursively, including unimported files, declarations and
generated files. Unknown folders and zero or multiple assignments fail before
the import graph runs. Both `check:fast` and full CI load this configuration.

`domain-direction-<owner>` rejects upward imports and imports between distinct
domains of the same rank. Type imports count. Rank-zero infrastructure roles
may collaborate, subject to the stricter contracts and kernel rules below.
Composition can import lower ranks. The retained `migrations/008.ts` import of
`acp-result-file.ts` stays within schema ownership, with no cycle exemption.
Schema may not import higher-ranked domains.

`domain-entry-<owner>` protects private domain folder modules. An owner may
import its own internals from both flat and folder members. Other core owners
use the folder's `index.ts`, except Store assembly until its later extraction.
Flat modules retain their existing import paths until their domain moves.
Contracts, generated validation and migrations are infrastructure rather than
domain entry points. Tests outside core may inspect private modules.
Cross-package code uses package exports. Package, layer, cycle and effect-gate
checks still apply.

The rule `kernel-independent` rejects imports from `kernel/` and the named
flat kernel modules to anything outside kernel infrastructure, `contracts/`,
`generated/` and `migrations/`. Type imports count. Fixtures reject both value
and type domain imports, including a flat kernel module, and allow dependencies
on the listed infrastructure. The historical migration helper stays at its
existing schema path and is not an allowed direct kernel dependency.

Fixtures reject value and type imports upward, peer imports, flat imports upward,
private imports across owners, unassigned files, unknown folders and overlapping
assignments. They accept downward imports through entries, same-owner imports in
both flat/folder directions, declarations nested in a known folder, and the
historical schema helper. A separate fixture proves that schema history still
fails the cycle rule. The fixture suite runs in full CI and has a dedicated
integration test selected by the fast check when its dependencies change.

For each later extraction:

- Use short filenames within domain folders, without repeating the domain name.
- Export the domain facade and public types through `index.ts`. Keep helpers private.
- Helpers point toward implementations and infrastructure, never their entry or facade.
- Use consumer-owned `ports.d.ts` or ports in the consuming module. Production
  files above 400 executable lines must not grow, including during port extraction.
- Preserve the usage pilot's dependency direction and per-module coverage floors.
  Its helpers use contracts, evidence and arithmetic helpers, without importing
  the ledger facade or domain entry.

Message modules live in `message/`. Other core domains and composition use
`message/index.ts`. Creation owns notice and linked-request persistence; receipt
processing keeps transport acceptance, model acceptance, attribution and playback
separate. `message/queries.ts` owns pending delivery, delivery attempts, message
selection, keyed notices and announcement lookup. Store retains the same public
methods and delegates to those queries with unchanged predicates, indexes,
bindings and ordering. These moves preserve event order and delivery rules.

Inbox modules live in `inbox/`. Other core owners use `inbox/index.ts`.
The entry exposes projections, source-change and model-read rules, repository
construction and the structural ports used by composition. Queries and read
preferences remain private. Store retains its existing inbox and outcome
repositories. Retrieval still marks the retrieved revision read, and history
and detail by ID can read it again.
