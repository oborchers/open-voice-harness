# Core domain map

This map assigns every module under `packages/core/src` after the usage pilot.
It describes ownership, not new packages. Flat modules stay at their existing paths
until their domain is extracted. `Store` remains the composition point and owns
transactions. No runtime contract or test behavior changes in this pilot.

## Module ownership

| Domain or role            | Modules                                                                                                                                                                                                                                                                                                                                      |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Conversation              | `conversation-calls.ts`, `conversation-folders.ts`, `conversation-listing.ts`, `conversation-memory.ts`, `conversation-outcomes.ts`, `conversation-search.ts`, `conversation-text-efforts.ts`, `conversation-text-models.ts`, `conversation-titles.ts`, `conversation-updates.ts`, `conversations.ts`, `model-history.ts`, `typed-inputs.ts` |
| Call and connection       | `voice-state.ts`                                                                                                                                                                                                                                                                                                                             |
| Agent tasks and approvals | `acp-output.ts`, `acp-result-file.ts`, `agent-attachments.ts`, `agent-cancellation.ts`, `agent-follow-up.ts`, `agent-presentation.ts`, `agent-target.ts`, `agent-task-folder.ts`, `agent-task-metadata.ts`, `agent-tasks.ts`, `approval-mode.ts`, `approval-scopes.ts`, `pending-input.ts`                                                   |
| Messages and inbox        | `inbox-preferences.ts`, `inbox-queries.ts`, `inbox-rows.ts`, `message-access.ts`, `message-delivery.ts`, `message-relevance.ts`, `messages.ts`, `model-inbox-read.ts`, `notice-validity.ts`, `operator-inbox.ts`, `project-inbox.ts`                                                                                                         |
| Tools and effects         | `effect-execution.ts`, `effect-gate.ts`, `remote-mcp.ts`, `tool-calls.ts`, `tool-transcript.ts`                                                                                                                                                                                                                                              |
| Settings                  | `config.ts`, `idle-policy.ts`                                                                                                                                                                                                                                                                                                                |
| Access                    | `auth.ts`, `browser-sessions.ts`                                                                                                                                                                                                                                                                                                             |
| Diagnostics               | `runtime-failures.ts`                                                                                                                                                                                                                                                                                                                        |
| Shared infrastructure     | `backend-contracts.ts`, `envelope.ts`, `event-scope.ts`, `event-versions.ts`, `json.ts`, `sqlite-schema.ts`, `validation.ts`                                                                                                                                                                                                                 |
| Composition               | `index.ts`, `store.ts`                                                                                                                                                                                                                                                                                                                       |
| Usage and costs           | `usage/index.ts`, `usage/usage-ledger.ts`, `usage/voice-measure.ts`, `usage/cost-warnings.ts`, `usage/usage-report.ts`, `usage/evidence.ts`, `usage/cost-periods.ts`, `usage/usage-cost-rows.ts`, `usage/usage-usd.ts`                                                                                                                       |
| Shared contracts          | Every module in `contracts/`, including generated wire types. Dependency-free public types and ports.                                                                                                                                                                                                                                        |
| Schema infrastructure     | Every module in `migrations/`. Ordered schema steps assembled by `sqlite-schema.ts`.                                                                                                                                                                                                                                                         |
| Generated validation      | Every module in `generated/`. Generated from the runtime schema.                                                                                                                                                                                                                                                                             |

## Import directions

All domains may import dependency-free `contracts/` and shared infrastructure.
Infrastructure owns validation, schema, JSON parsing, event metadata and backend
contract helpers. `envelope.ts` retains its existing type-only `Store` dependency.
Schema initialization owns migrations. Generated validators depend only on their
format runtime. These are infrastructure directories, not domain entry points.

The following cross-domain dependencies already exist and remain permitted.
This table includes type-only dependencies on `Store`, not just runtime calls.
It grants no exception to package, layer, cycle or effect-gate rules.

| From                      | Permitted existing targets                                                                    |
| ------------------------- | --------------------------------------------------------------------------------------------- |
| Agent tasks and approvals | Composition, Messages and inbox, Tools and effects                                            |
| Call and connection       | Conversation                                                                                  |
| Conversation              | Agent tasks and approvals, Messages and inbox                                                 |
| Messages and inbox        | Access, Agent tasks and approvals, Composition                                                |
| Tools and effects         | Composition                                                                                   |
| Usage and costs           | Contracts only outside its own folder                                                         |
| Composition               | All domains through their entry points. `store.ts` may also assemble private implementations. |

For every domain subfolder in core, `domain-entry-<folder>` rejects imports of
private modules from elsewhere in core. `index.ts` is its entry point. Imports
within the same domain and imports from `store.ts` are allowed. The rule discovers
folders automatically, except `contracts`, `generated` and `migrations`.
Root modules also use domain entries, including the package's public `index.ts`.
Tests outside core may inspect private modules. Cross-package code continues to
use package exports under the existing public-package rules.

## Usage pilot

| Module                      | Action and dependency direction                                                                             |
| --------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `usage/index.ts`            | New domain entry. Exposes ledger, report, warning report, periods and public owner/measure types.           |
| `usage/usage-ledger.ts`     | Move and reduce the ledger facade. Calls voice measurement and conversation report helpers.                 |
| `usage/voice-measure.ts`    | New extraction. Converts readings and cumulative differences. Uses evidence types and decimal USD helpers.  |
| `usage/cost-warnings.ts`    | New extraction. Aggregates cost windows. Uses evidence helpers, cost rows, periods and decimal USD helpers. |
| `usage/usage-report.ts`     | New extraction. Paginates and aggregates evidence. Uses shared evidence helpers.                            |
| `usage/evidence.ts`         | New extraction of shared types, metrics and evidence helpers. Uses contracts only.                          |
| `usage/cost-periods.ts`     | Move. Calendar cost windows, depends on contracts.                                                          |
| `usage/usage-cost-rows.ts`  | Move. Bounded database reads, depends on contracts.                                                         |
| `usage/usage-usd.ts`        | Move unchanged. Decimal USD arithmetic, no imports.                                                         |
| Core `index.ts`, `store.ts` | Update imports to the usage entry. No new public package exports.                                           |

No helper imports the ledger facade or the domain entry. The entry points toward
implementations, which point toward evidence and arithmetic helpers.
The existing core coverage floors still apply to every new production module.
The guardrail fixtures reject a private cross-import and accept the domain entry,
Store assembly and same-domain imports. They run in static CI and an affected
integration test in `check:fast`.

## Rules for subsequent domains

- Use short filenames within a domain folder, without repeating the folder name.
- Export only the domain class, facade functions and public types from `index.ts`.
  Keep implementation helpers private to the domain.
- Keep dependencies directed toward implementations and shared infrastructure.
  Helpers must not import their domain entry or facade. This avoids barrel cycles.
- Domains use narrow ports in shared infrastructure instead of importing `Store`
  directly. When extracting the remaining domains, replace the existing type-only
  Store dependencies listed above with those ports. Store remains the composition
  point and passes those dependencies to the domain.
