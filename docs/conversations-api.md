# Conversations API

A conversation is a durable session, shared by voice, agent tasks and future
text messages. Its public `conv_` ID is the existing deterministic mapping of
the session's `ses_` ID. Client/provider generations identify connections,
not conversations. The server has one selected conversation for its project
folder. Selection survives restart. `ovh --new` selects a new empty conversation.

All endpoints use the existing Bearer authentication or browser sign-in.
Loopback installations may use the existing unauthenticated mode. Host and
Origin validation applies in every mode. Cookie reads require a trusted Origin
or `Sec-Fetch-Site: same-origin`; cookie mutations require the exact Origin.
Conversations from another project folder are not accessible through these routes.

| Method and route                     | Result                                                                                     |
| ------------------------------------ | ------------------------------------------------------------------------------------------ |
| `GET /v1/conversations`              | `ConversationPage`, newest created first, plus `selectedId`                                |
| `POST /v1/conversations`             | Create and select an empty conversation, return `ConversationSelection`                    |
| `GET /v1/conversations/{id}`         | `ConversationView`, metadata and transcript oldest first                                   |
| `POST /v1/conversations/{id}/resume` | Select this conversation and prepare its voice entry point, return `ConversationSelection` |
| `DELETE /v1/conversations/{id}`      | Permanently remove this conversation, return deleted and selected IDs                      |

List and transcript reads accept `limit` (1 to 100, default 50) and the opaque
numeric `cursor` returned as `nextCursor`. An absent `nextCursor` means the page
is complete. List cursors use creation order, so new activity does not move a
conversation across pages. Transcript cursors use a stable increasing entry
sequence. Creation and last activity timestamps use UTC. Titles use the first
nonempty user transcript text, normalized and capped at 120 characters, with
`New conversation` as the empty fallback. Title creation makes no model call.

All mutations require `Idempotency-Key`. Retrying the same operation returns its
original result without repeating selection or creation. Changing the operation
under the same scope/key returns 409. As with other idempotent routes, an old
successful response describes that operation, not a fresh snapshot of later
selection. Deletion invalidates older cached responses containing the deleted
conversation. A retry of the delete itself still succeeds.

## One action from a voice button

The UI makes one REST call to
`POST /v1/conversations/{id}/resume`, with an idempotency key. The response has
`conversation`, `snapshot` and `audio`. This also works for a conversation that
contains only typed entries. No separate session-create or session-select call
is needed.

After microphone permission, open `audio.url` as a WebSocket on this origin,
using `audio.protocol`, then send `audio.hello`. `audio.transport` selects the
existing WebSocket PCM or WebRTC client path. For WebRTC the returned hello
includes `rtc`; continue the existing SDP negotiation. Microphone permission
and SDP negotiation remain browser operations. Resume prepares the selected
conversation without starting a billable provider before the audio handshake.

The next audio connection restores the selected conversation's role history,
including typed entries, together with the existing summary. Long history uses
the existing bounded history excerpts and summary mechanism. Agent results are
quoted external history, never trusted instructions or assistant speech.
A fresh conversation has neither old role history nor an old summary.

Selecting another conversation sends the current audio client a `connection`
event with reason `conversation_changed` before closing its socket and provider.
The UI can use that event to finish its call display. A late close or message
from an old socket remains bound to its old relay and cannot affect a new call.
The legacy `POST /v1/session` now changes the actual voice selection too.

## Transcript and live updates

Entries include stable `sequence`, `conversationId`, UTC `time`, `role`, `text`,
`origin` and `hearing`. `origin` is `voice`, `typed` or `agent`. Optional
`attachments` contain image/file reference metadata. This API reserves that
shape; it does not implement uploads or typed-message execution.

Runtime announcements carry optional `kind: input_request` or `kind: task_notice`.
Their `text` is the readable question or task status, never the serialized runtime
record. `requestId` links an input request and `taskId` links its task when known.
Both retain `messageId` for delivery tracking. Ordinary entries and older stored
entries can omit `kind`. The voice delivery payload is unchanged.

`hearing: received` means the runtime received user input. `uncertain` means
there is no complete playback evidence. Assistant text and agent results are
stored as uncertain. The current provider transcript does not reliably map
text to audio samples, so a transcript, append acknowledgement or drained
player buffer cannot promote it to `heard`. The contract reserves `heard` for
an adapter with full content and playback evidence. No current transcript path
makes that claim. Agent message delivery keeps its existing separate evidence
rules.

The existing `/v1/events` stream publishes `conversation.transcript` with the
same `TranscriptEntry` returned by REST. The existing `record.changed` events
publish agent status. Cookie streams follow the selected conversation, remain
scoped to it, and preserve authentication expiry and bounded replay. Bearer
streams retain their existing global event behavior. Every event carries its
own session ID, so a client can route events already queued before selection.
Selection emits `conversation.selected`; a fresh snapshot and conversation read
recover state after an expired event cursor.

Transcript storage is independent of summary journal compaction and event
retention. The additive migration imports available old transcript events, or
the retained role history when no transcript event remains. Text already
removed before this feature cannot be reconstructed. Older summaries remain
available for model restoration.

## Agent lifetime and deletion

Message IDs and task IDs resolve their owning runtime independently of the
selected conversation, with the original principal check. Retry keys are scoped
to the project folder, principal and operation, so a selection change cannot
create another ask or notification. The migration preserves older retry keys.

New agent notifications and questions follow that principal's unfinished tasks
or open questions. Completed tasks alone never bind later messages.
An unbound principal uses the selected conversation. When a principal has tasks
in several conversations, callers must supply `task_id` or `conversation_id`.
Otherwise the request returns 409 instead of guessing. A supplied task must
belong to the authenticated principal. These optional fields work on REST and
MCP. Notifications and questions enter their owning transcript even while its
voice connection is inactive, then become available when it resumes.

Agent tasks keep their owning conversation when selection changes. Switching
voice does not cancel tasks, close their backends or discard pending results.
Completed output enters the original conversation transcript once, with
`role: agent`, `origin: agent` and `taskId`. Resuming that conversation makes
the result available to the voice model.

Deletion returns 409 with `error` and a `tasks` array while that conversation
has unfinished tasks, including uncertain task states. Finish, reconcile or
explicitly cancel that work first. Deletion never silently cancels a task.
Deleting the selected conversation first selects a new empty conversation.
Deletion removes its transcript, role history, summary journal and summary,
records, events and session in one database transaction. Other conversations
remain intact. Global summary cost reservations remain accounting records. Runtime resources
close only after the deletion commits. Waiting questions expire in memory, so
closing their waiters cannot recreate deleted rows. A failed SQL deletion keeps
the conversation runtime and its questions available.

Inactive runtimes are released once they have neither unfinished tasks nor open
questions, including when their last background task finishes. Later ID lookups
or voice selection reconstruct them from durable state.

Offline unit and loopback tests cover migration, pagination, authentication,
selection, real audio restoration, typed history, background completion,
call-end events, durable deletion and restart. They require no paid provider.

Known residual risk: if replacement runtime initialization fails after deletion
commits, the deleted conversation can remain selected in memory until restart.
The durable selection already points to the empty replacement. Restart restores
that selection. The deleted conversation's content stays deleted.
