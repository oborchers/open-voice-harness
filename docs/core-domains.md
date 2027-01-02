# Core domain map

Every production file under `packages/core/src` has one domain or infrastructure
owner. `.dependency-cruiser-ownership.cjs` assigns ranks, recursive folders,
flat infrastructure and composition files, and physical SQLite tables.

## Ranks and data ownership

A domain may import another domain only at a strictly lower rank, including type
imports. Same-domain imports are allowed. Domains at the same rank remain
independent. Upward collaboration uses IDs and consumer-owned ports wired by
composition. `agent-task` and `tool-call` are separate domains at rank 5.

| Rank | Domain or role               | Responsibility and owned data                                                                                                                                                                                                                                                                                                                         |
| ---- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | kernel                       | Database connection, transactions, event log, replay, cursors, idempotency and session rows. Physical tables: `sessions`, `records`, `events`, `retention`, `idempotency`.                                                                                                                                                                            |
| 0    | contracts, generated, schema | Shared types and ports, generated validation and ordered schema steps.                                                                                                                                                                                                                                                                                |
| 1    | usage                        | Usage and costs: `usage_coverage`, `usage_evidence`, `usage_connections`.                                                                                                                                                                                                                                                                             |
| 1    | access                       | Authenticated sender and tokens: `issued_tokens`, `configured_token`, `browser_sessions`, `oauth_key`, `oauth_clients`, `oauth_families`, `oauth_codes`, `oauth_tokens`. The OAuth repository lives in server platform.                                                                                                                               |
| 1    | settings                     | Configuration and idle rules.                                                                                                                                                                                                                                                                                                                         |
| 1    | diagnostics                  | Runtime failures and diagnostic events. Kernel stores events and increments their counts through an owner command.                                                                                                                                                                                                                                    |
| 2    | conversation                 | Conversation, Viewed, Selected, transcript and typed interaction: `conversations`, `selected_conversations`, `conversation_folders`, `transcript`, `model_attachments`, `live_recordings`, `conversation_entries`, `conversation_memory`, `summary_charges`, `conversation_text_models`, `conversation_text_efforts`, `typed_inputs`, `typed_output`. |
| 3    | call                         | Call, Connection, recovery and generations: `voice_state`, `conversation_calls`, `conversation_call_gaps`. Owns the meaning of generation counters in `sessions`.                                                                                                                                                                                     |
| 3    | artifact                     | Texts and files shown beside a conversation, at most one open: `art_` records.                                                                                                                                                                                                                                                                        |
| 4    | request                      | Open requests, answers and Approval: `req_` records and `approval_modes`.                                                                                                                                                                                                                                                                             |
| 4    | decision                     | Decisions, their answers and senders, orders and their recipients: `senders`, `decisions`, `decision_entries`, `orders`, `recipients`.                                                                                                                                                                                                                                                                     |
| 5    | canvas                       | Items, arrangement, command log and sheets: `canvas_items`, `canvas_views`, `canvas_commands`, `documents`.                                                                                                                                                                                                                                           |
| 5    | agent-task                   | Agent task and Result: `task_` records, `acp_output`, `acp_output_text`, `acp_result_files`.                                                                                                                                                                                                                                                          |
| 5    | tool-call                    | Tool call, remote Model Context Protocol (MCP) tasks and effect execution: `call_` records and `hosted_results`.                                                                                                                                                                                                                                      |
| 6    | message                      | Notice, Question, Delivery attempt, relevance, forwarding and routing queries: `msg_` and `att_` records.                                                                                                                                                                                                                                             |
| 7    | inbox                        | Views across conversations, the word search of `recall` and read state, also of texts that another sender wrote: `inbox_hidden_notices`, `inbox_read_preferences`.                                                                                                                                                                                    |
| 8    | composition                  | Assembly, cross-domain use cases, the shared transaction and central write command. Store remains the public facade.                                                                                                                                                                                                                                  |

The `records` table stays shared physically. Domain ownership follows record
kind and ID prefix. A generic storage API does not grant permission to change
another domain's records. Cross-domain SQL reads must follow the same rank
direction. The table check verifies physical write targets. It does not prove
record-kind ownership or SQL read direction.

## Terms, records and code names

- Artifact: `art_` records of `artifact`. `data.file` marks a
  [file artifact](conversations-api.md#files-as-artifacts).
- File: the server platform (`AttachmentFiles`) keeps bytes and extracted text on
  disk, outside the core tables. An agent's result files are in `acp_result_files`.
- Typed message: `typed_inputs` and `typed_output` of `conversation`, `txt_` IDs,
  `TypedMessage` and the event `conversation.message`. The
  [conversation contract](conversations-api.md) describes where one goes.
- Titles and summaries: `packages/live/src/background-models.ts` fixes the models.
  With `profile.summary.maxUsdPerHour` both reserve from one hourly budget in
  `summary_charges` of `conversation`. Usage evidence belongs to `usage`.
- Read state versions: a result counts by its latest transcript entry, an artifact
  by the last version that another sender wrote, a notice or question has revision 0.
- Call: `call_` records, `Call` and `CallId` are tool calls. Voice calls are rows of
  `conversation_calls` with a plain `callId` string.
- Message: `Message` and `msg_` records are notices and questions. Topic and context sentence are
  fields of the message, stored once in its data; they come from the sender and assure nothing.
- Dispatcher: the [role](architecture.md#role-glossary) chooses tools.
  `ToolDispatcher` in server bootstrap only runs the chosen calls.

## Module ownership and public entries

Every domain lives in its named folder and exposes `index.ts`. Other core owners,
including Store and composition, import through that entry. An owner may import
its own private modules directly. Tests outside core may inspect private modules.
Cross-package code uses package exports.

| Owner                                           | Paths relative to `packages/core/src`                                                                                                                                                              |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| kernel                                          | `kernel/`, `backend-contracts.ts`, `deleted-file.ts`, `envelope.ts`, `event-scope.ts`, `event-versions.ts`, `json.ts`, `kernel-errors.ts`, `result-images.ts`, `sqlite-schema.ts`, `validation.ts` |
| contracts                                       | `contracts/`                                                                                                                                                                                       |
| generated                                       | `generated/`                                                                                                                                                                                       |
| schema                                          | `migrations/`                                                                                                                                                                                      |
| usage, access, settings, diagnostics            | Each owner's named folder                                                                                                                                                                          |
| conversation, call, artifact, request, decision | Each owner's named folder                                                                                                                                                                          |
| canvas, agent-task, tool-call, message, inbox   | Each owner's named folder                                                                                                                                                                          |
| composition                                     | `composition/`, `index.ts`, `store.ts`, `store-views.ts`, `conversation-deletion.ts`, `artifact-deletion.ts`, `file-deletion.ts`, `runtime-composition.ts`, `runtime-composition-ports.d.ts`       |

Folders include files recursively, including declarations. Unknown folders and
zero or multiple module assignments fail. Contracts, generated validation and
schema are infrastructure roles rather than domain entry points.

`migrations/021.ts` creates the complete baseline schema. Later steps follow it
from 022. Keep published steps stable.

The event log holds events of a session and, with `folder` instead of
`session_id`, events of the working folder itself. Only the kernel's `feed` returns
both; `events` returns session events.

## Ports, composition and writes

A port belongs to the domain that consumes it. Define narrow structural ports
there. A domain can import a lower domain's entry directly. Composition binds
ports for collaboration toward higher ranks. Domains never import Store,
including as a type. `kernel-errors.ts` owns `Conflict` and `CursorExpired`.
Store and the package index re-export the same classes.

Store retains its public methods and fields. Kernel owns raw record writes,
`record.changed`, transaction handling and event publication after commit.
The central write command combines raw storage, the previous record, transcript
rules and inbox rules in the same transaction. Preserve event count, order,
references and source. Transcript rules include empty entry handling and the
`role !== 'agent'` condition. Internal coordination needs no new stored events
or outbox. Server `bootstrap` remains the process composition root.

`runtime-composition.ts` assembles `AgentTasks`, `Messages` and `MessageDelivery`.
Agent-task consumes ports for linked-message validity and inbox result handoff.
Message consumes a port for model acceptance of deliveries and one for the wording
and confirmation of task notices. Request owns request expiration. Composition
connects those operations without upward imports.
`runtime-composition-ports.d.ts` holds the public message/inbox port intersection.

`store-views.ts` preserves the old conversation and voice query paths through
bound owner operations. `store.inbox` and `store.modelHistory` reference the same
repositories as their conversation aliases. `store.messageRouting` and
`store.toolCallQueries` expose their owner queries.

`conversation-deletion.ts` owns the combined `unused()` check, retry retirement
and deletion. Owner operations remove history, voice state, raw records, hosted
results, events, metadata and the session in the existing order and shared
transaction. `store.conversations` retains the public `unused()` and `remove()`.

`artifact-deletion.ts` removes one text behind `store.deleteArtifact()`: its
record, its wording in tool calls, notices, transcript entries, events and
receipts, and a saved provider recording.

Record-kind ownership is distinct from physical table ownership. The write port of
each domain takes its own record kinds only, and `tests/owner-writes.types.ts`
fails the type check otherwise. `message` leaves the request of a question to
`request` and the confirmation of a task notice to `agent-task`. The physical SQL
check does not certify record kinds. Composition may write every kind.

## Enforced checks

Both `check:fast` and full CI run the following checks:

- Recursive module ownership loads before the dependency graph. Unimported files,
  declarations and generated files count.
- `domain-direction-<owner>` rejects upward imports and imports between distinct
  domains of the same rank. Type imports count. Rank-zero infrastructure roles
  may collaborate, subject to the stricter kernel and contracts checks.
- `domain-entry-<owner>` rejects private imports from other core owners.
  Store and composition follow the same rule as domains.
- `core-store-backref` allows only the package `index.ts` to import `store.ts`.
- `kernel-independent` limits kernel imports to kernel, contracts, generated
  validation and migrations.
- `scripts/table-ownership.ts` checks SQL write targets in every core TypeScript
  file against the same ownership map. `INSERT`, `REPLACE`, `UPDATE` and `DELETE`
  may target only the owner's tables or run in composition. Schema steps may
  initialize and migrate all declared tables. New schema tables need one owner.
  Duplicate table assignments and unknown write targets fail. So does a listed
  table that no schema step creates. The scanner reads
  string literals, concatenations and templates. Fixed `for...of` table lists
  resolve to their members. Unresolved dynamic write targets fail. SQL comments
  and string values do not count as write statements. A table listed under
  `writers` takes writes from that one file only: `inbox_read_preferences` from
  `inbox/read-state.ts`, the owner of the read state. This is a static check,
  not general SQL data-flow analysis or a check of server platform repositories.
- `tsconfig.core-ports.json` checks core port declarations and imports with
  `skipLibCheck: false`, without ambient dependency types.

Package, layer, cycle and effect-gate checks also apply. Fixtures reject upward
value and type imports, peer imports, Store private imports, unknown or overlapping
module ownership, and schema cycles. Table fixtures reject foreign writes,
unknown tables and unresolved targets. They accept owner writes, composition,
schema initialization, reads and fixed owner table lists. Full CI runs all
fixtures. The table fixtures also run directly in the fast gate. Dedicated integration
tests exercise the table and entry checks
and are selected by the fast check when their dependencies change.

Keep domain filenames short. Export facades and public types through `index.ts`
and keep helpers private. Preserve per-module coverage floors and the size rule:
production files above 400 executable lines fail the check.
