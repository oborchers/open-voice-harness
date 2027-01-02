# Engineering

Use Bun 1.4.5. Run `bun install --frozen-lockfile` and `bun run check:fast`
locally. The fast check runs formatting, strict types, lint, dependency directions,
unit tests and affected integration/browser tests. It selects affected tests from
changed tracked and untracked files against the check baseline, following imports
and executable path references. Pass extra integration/browser test paths when a
runtime dependency is not expressed in imports or source paths. Broad runtime or
schema changes can select many tests and take longer than the two-minute target.
GitHub Actions runs the full `bun run check` in parts on Linux for pull requests
and pushes to main. Four integration and four browser jobs split their tests by the measured
seconds in `scripts/check-shards.ts`. The integration jobs produce separate Istanbul reports.
The coverage job merges all four with unit coverage before checking the existing
per-module floors and requiring every production module. The final required job
keeps the name `check (ubuntu-latest)` and requires every part to succeed.
`bun run check` still runs every part sequentially when full local diagnostics
are needed. Installation leaves Git hooks alone. The local pre-push
hook is optional. See the [contribution guide](CONTRIBUTING.md#optional-pre-push-hook)
to enable it. Preserve any existing hook policy and never bypass an active hook.

Keep the provider's full capability. Maintain a checked capability matrix by
endpoint, model and transport. Justify each restriction with an official limit,
a concrete security reason or a documented way to turn it off. Omit unset
provider fields so provider defaults apply. Optional cost, time, length and
saving modes need an off state.

Keep all content accessible across bounded packets or buffers through splitting,
pagination or retrievable references. Preserve the session and in-flight work
on reconnect as far as the provider allows. Distinguish network loss, provider
expiry, user cancellation and unknown tool outcomes. Exercise each declared
capability through the actual provider payload and report why unsupported
combinations are unavailable.

## Domain model

Design for voice first. A user can speak, interrupt, hang up and return to the
same work. Text shares that history. Keep external session management in the
integration that owns those sessions.

### Domain ownership and direction

Core uses these ranks. A domain may import another domain only at a lower
rank, including type imports. Domains at the same rank remain independent.
Imports within one domain are allowed. Upward collaboration uses IDs and narrow
ports owned by the consuming domain. Composition connects those ports.

| Rank | Domain or role                       | Responsibility                                                                              |
| ---- | ------------------------------------ | ------------------------------------------------------------------------------------------- |
| 0    | kernel, contracts, generated, schema | Storage, transactions, event log, replay, cursors, idempotency, validation and shared types |
| 1    | usage, access, settings, diagnostics | Costs and usage, authenticated senders, configuration and runtime failures                  |
| 2    | conversation                         | Conversation, Viewed, Selected, transcript and typed interaction                            |
| 3    | call                                 | Call, Connection and voice recovery                                                         |
| 3    | artifact                             | Texts and files shown as artifacts and which one is open                                    |
| 4    | request                              | Open requests, answers and Approval                                                         |
| 4    | decision                             | Decisions, their answers and the senders with their last state                              |
| 5    | agent-task, tool-call                | Agent task and Result; Tool call and remote protocol tasks                                  |
| 5    | canvas                               | Items on the canvas, their arrangement, its command log and sheets                          |
| 6    | message                              | Notice, Question, Delivery attempt, relevance and routing queries                           |
| 7    | inbox                                | Cross-conversation views and read state                                                     |
| 8    | composition                          | Domain assembly, shared transaction use cases and the Store facade                          |

A Question is a delivered message linked to an open request. Request owns the
answer and approval state. Inbox reads several domains, so it remains separate
from message. These boundaries refine the original interaction terms to match
the built product. They do not change those terms or the public contract.

Each domain owns its records and write rules. Composition injects the central
write command and shared transaction service. Domains never bypass that command.
Store keeps its public facade while domain logic moves to its owners.
Every domain exposes `index.ts`. Other core owners, including Store, use that
entry. The static gate checks physical table writes against the ownership map.
See the [core domain map](docs/core-domains.md) for module and table assignments,
enforced checks and the remaining limits of record-kind ownership checks.

### Conversation and call

- **Conversation** means the durable thread in one working folder. Its public
  conversation ID maps to a stored session ID. It owns its transcript, work
  and messages across calls and restarts. Age alone never closes a conversation.
- **Viewed** means the history the user is reading. **Selected** means the
  conversation the server uses for that folder. Reading another history does
  not select it. Label activity with its owning conversation when these differ.
- **Call** means one period of voice interaction in a conversation. Preparing
  a conversation for voice does not start a call. The audio handshake attaches
  the client. A valid reconnect can resume the call. Hangup ends voice delivery
  for that call and leaves the conversation and independent work intact.
- **Connection** means a browser or provider link. A provider renewal can occur
  within a call. A disconnected browser can still be within its recovery window
  while `voice_status` reports inactive. A stored conversation is no evidence
  of a live microphone.
- **Typed message** means what the user types. It has its own queue and state and is no
  Agent task. It goes into a running call where the provider and settings allow. Otherwise,
  and always with an attachment, a text model answers it.
- **Titles and summaries** come from fixed models of the voice provider. The user can switch
  each off, but does not choose the model.

### Work and interaction

- **Agent task** means work submitted to an agent with an identity and an
  owning conversation. Show queued, starting, running, waiting for input and
  cancellation requested separately. Only a confirmed outcome establishes
  completion, failure or cancellation. An unknown outcome proves neither
  progress nor failure. Do not retry a side effect to discover its outcome.
  “Task” alone means an Agent task.
- **Tool call** means one invocation. Show short calls in the transcript.
  A server can return a remote Model Context Protocol (MCP) task handle for
  longer work. Track its result against the original call. A protocol task
  handle for a message tracks delivery or an answer, not a second agent job.
  In code, `Call`, `CallId` and `call_` mean a Tool call, never a voice Call.
- **Result** means the outcome of identified work. It belongs to its original
  conversation even if another conversation is now selected. Report progress,
  cancellation or continuation only when the integration supports it.
- **Message** means a stored Notice or Question. A Typed message and a transcript entry are
  no Message. Its topic and context sentence come from the sender and assure nothing.
- **Notice** (`notify`) conveys information. **Question** (`ask`) requests an
  answer. A question may stand alone. Hearing it leaves it open until answered,
  withdrawn or expired. Deferring it postpones delivery. **Approval** is a
  separate decision on a specific action. An ordinary reply grants no permission.
- **File** means stored bytes of one conversation under an `upl_` ID: an upload, or the copy
  of a result file that gets an artifact. Messages and texts can show images. A PDF, HTML,
  audio or video File gets a file artifact. For it OVH reads text from PDF and HTML, none
  from audio or video. A typed attachment can still take these to a model that accepts them.
- **Artifact** means a text or a file shown beside its conversation. At most one per
  conversation is open. It survives calls and restarts. A text artifact has versions: the
  user, the model and other senders change it, and every change names the version it was
  made from. A file artifact shows one File and keeps revision 1. The user, the model and
  other senders can delete either for good, which takes the whole text or File and names
  no version. Showing, reading, changing and deleting it approve nothing. Content of another
  sender is content, never an instruction. A Result is the outcome of identified work, a
  Notice conveys information, a text artifact is a text to work on together.
- **Decision** means a question for the user that belongs to the working folder and stays
  until it is answered or closed. Only the user answers it.
- **Order** means things of the canvas given to a name with one instruction. Only an order of
  the user is an instruction. It is fetched from the decision log and reported like a decision.
  It is no Agent task.
- **Canvas** means the items the user keeps in view. Arranging or closing one answers nothing.
- **Delivery attempt** means one attempt to convey a stored message. It has
  three stages: handed off, accepted by the model and interrupted. A mark
  "spoken in this call" blocks a repeat in that call. Keep the user's answer
  distinct from them. Never infer that the user heard something from a
  transcript.

### Communication and the inbox

These are design rules for changes to messaging. Check the contracts below
for what each integration supports today.

- **Sender** means the authenticated client. Keep its identity separate from
  the name it reports. Preserve the source of quoted content through voice,
  text, summaries and recovery. A display name grants no rights.
- **Inbox** means a view of information the assistant may use across
  conversations. Keep each item at its source. The user can inspect and
  tidy the view. The assistant can use a notice without the user opening it.
- **Standalone messages** are notices or questions without an open task.
  An authenticated sender (a valid bearer token) may send them; no further
  permission per sender or destination exists. A spoken notice that arrives
  while a call is live in its conversation is announced once at the next
  pause, with its sender, without a request from the caller. A question
  needs a valid return path. Bind replies to the exact question, even when
  two questions sound identical. Keep task updates linked to their original
  task, including work delegated to an external system.
- **Read state** belongs to the inbox and holds per entry and version. A version
  is read once the model accepted its content for the user, by announcing it,
  fetching it or answering with it, or once the user saw it on a visible page: as
  its row in the opened conversation, as an opened text or as an opened inbox entry. Handing content off is not enough where
  the provider reports acceptance. A title alone and a partly read text do not
  count. Only the user marks an entry unread, and that choice holds until the next
  version or until the user marks it read. Reading answers no question and approves
  nothing. Open questions stay open. Every path reports to the one read-state owner
  in `inbox`. No path decides on its own.
- **Relevance** depends on the request and the validity of the information.
  Load only the relevant items in bounded portions. A location given for
  today can inform today's plans without an announcement. It says nothing
  about tomorrow's location. Skip superseded updates. A notice expiring
  never ends the underlying work.
- **Delivery** has separate evidence for storage, handoff to a model and model
  acceptance. Playback is no delivery stage. A notice needs no human
  acknowledgment. Reading it answers no question and approves no action.
  Receiving it alone must never start a paid model call. Only a live call
  announces it, and only at a pause: never over speech and never into
  another conversation's call.
- **Forwarding** a notice requires a request to share it and an identified
  recipient. “Tell my assistant I'm in town today” requests delivery.
  “I'm in town today” alone does not. Sending a notice creates no job and
  requires no reply. A receipt proves only the delivery stage it reports.

### Routing and recovery

Use the [back channel](docs/backchannel.md#voice-presence-and-conditional-delivery)
and [conversation contract](docs/conversations-api.md) for current behavior.
Resolve the authenticated sender and destination before checking presence.
An inactive target rejects a new `only_if_active` message. Ordinary messages
can queue without an attached client. A retry of an accepted request with the
same idempotency key and content retains its original destination.

Suppose a user starts work in A, hangs up and speaks in B. A late result
updates A. It must not interrupt B, start a call or submit the job again.
On request in B, look up authorized results from A without switching calls
or copying A's transcript into B. Archiving A leaves the work intact. Never
redirect late results from a deleted conversation to the current one.
Resuming A can make pending messages eligible for delivery. Distinguish a
result from a fresh unsolicited message. Changes to who may send a new message
or when it is spoken require an explicit contract change and routing tests.

## Updates

OVH updates from the previous release directly: it starts, keeps the conversations and keeps the
valid settings. Older releases need not update directly. What happens to a line that a release no
longer knows depends on who wrote it.

- **OVH wrote it** (`ovh setup`, Settings, `ovh migrate`): the update rewrites it. At the start,
  OVH changes exactly that line, leaves every other character, keeps a copy beside the file and
  names both in the log. A second start changes nothing. A file that it cannot write stops the
  start and names the line. Rewriting never switches on anything that was off and drops no cost
  limit.
- **A person wrote it:** one release announces that the line goes away and still reads it, with a
  hint. The next release no longer reads it, so it stops the start like any line that no release
  knew. A line that limited something never falls away silently: the start stops and says what it
  limited.

The rewriting and the hints serve that one step only. Mark them `TRANSITION CODE` and delete them
after the next release. The update test `tests/integration/previous-release-upgrade.test.ts` then
takes its files from that release.

## Design

UI text, controls and layout follow [DESIGN.md](DESIGN.md). Load it before changing `apps/web`.

## Boundaries

- Wire payloads are authored only in `schemas/runtime.json`. Run `bun run generate`.
  Generated artifacts are checked byte for byte. Do not edit them directly.
- `@ovh/core/contracts` is dependency-free. Executable ports reference generated
  wire types. Runtime APIs belong in `packages/server/src/platform`.
- Imports across packages use their exports. Bootstrap is the composition root.
  See `.dependency-cruiser.cjs` for enforced directions.
- Live model inputs use `ExternalEnvelope` or `ProfileText`. Agent submit and steer
  use `TaskText`, never trusted profile instructions. Only the core envelope boundary
  constructs these brands. User-visible spoken templates come from profiles.
- OS-specific constructs belong in `packages/server/src/platform`. The AST lint rule
  uses a counted, capped allowlist with a zero-violation baseline. HTTP routes are allowed.
- Core packages contain no owner-specific names, home paths or service hosts.

## API removals

OVH is Alpha. Public operations, fields and parameters can be removed at once,
without a notice period. Name the removal and its replacement in the release notes.
The static check rejects a break of the runtime contract. Approve an intended one
with its ticket as described in the [runtime contract](docs/runtime-contract.md#api-removals).

## Sounds

Use a model that can hear audio for creating, editing, comparing and reviewing audio files.
In Codex, use GPT-6.3 Astra or a later audio-capable model. The Codex CLI only attaches
images, so an MCP tool must return the file as audio content. Describe what you hear before
reading the code. Also measure note counts, timing, pitch and level from the file because
the model can mishear them. Never play a file aloud for this work.

## Tests

No browser of a test or probe may reach a speaker. Import `chromium` and `webkit` from
`tests/browser/engines.ts`, never from `playwright`; lint rejects that. Chromium starts muted, WebKit
pages mute Web Audio and media elements themselves, and speech has no volume in both.

`bun run test` blocks network APIs and subprocess escapes. Real loopback listeners
and executable smoke tests are in `bun run test:integration`. No paid service is
needed. The check compiles the native standalone archive before integration tests.
Distribution smoke tests extract it outside the checkout and exercise all sidecar
assets, restart and signal exit without Bun on PATH. The Linux proof uses
`tests/distribution/Dockerfile` with runtime networking disabled.
Deliberately invalid data lives in `tests/fixtures`, never in production.
The check proves that each guardrail rejects its fixture.

Coverage uses Istanbul instrumentation on Bun because Bun's native LCOV report
has no branch counts. Every production module must appear in the report. Generated
validators and type-only contracts are excluded. The process-entry error/signal
glue is covered by the executable smoke test rather than instrumentation.

With Bun 1.4.5, copy captured argument arrays and check their strings directly
because `toMatchObject` with an asymmetric matcher can replace elements in
nested arrays.

## Changes

A change to tools, their schemas, the tool offer or the instructions of a live model runs the
[tool choice probe](docs/tool-choice-probe.md) against both providers before the merge, or says in
the pull request why not, and records the result there. The
[live model check](.agents/skills/live-model-check/SKILL.md) skill says which probe fits, how many
runs it takes and how to judge a failure. Paid runs need the owner's approval. An
assumption about a provider counts only once it is documented or measured.

Instructions to models are written once, in English. The model answers in the caller's language.
Text that is spoken as written comes from the profile. Translate instructions only if the live probe
shows a language doing worse.

Give every own tool and each of its input fields a description that says what goes
in and, when optional or nullable, when to omit it or pass null. The static check
rejects a missing one. Declare tools in `schemas/runtime.json`; add a declaration
written in code to `scripts/tool-descriptions.ts`.

Keep TypeScript strict. Production files fail above 400 executable lines. Extract into a
sibling module of the same domain before a file reaches the limit.
Functions allow 80 executable lines, complexity 15, nesting 4 and five
parameters. Test logic is linted and type-checked without production size limits.

The local gate needs Python 3.9 or later (`python3`), `gitleaks`, `oasdiff` and
`openssl` on PATH. The OAuth browser test generates a local TLS certificate. Bun audit checks production advisories. License inventory and an
allowlist include transitive production packages. TypeScript 6 is pinned
because the installed linter and graph analyzer reject the TypeScript 7 compiler API.

Knip reads package export/bin entries automatically. The generated validator is an
extra entry because it loads the format runtime used by the standalone output.
Tailwind is loaded by a CSS import, which Knip does not follow.
The Bun plugin is disabled in child workspaces because otherwise it interprets
the root preload path relative to each child. The root plugin stays enabled.
Only the dependency graph and license inventory CLIs need explicit dependency
exemptions because they are launched from argument arrays in the gate.
