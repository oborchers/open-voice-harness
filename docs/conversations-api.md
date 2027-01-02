# Conversations API

A conversation is a durable session, shared by voice, agent tasks and
text messages. Its public `conv_` ID is the existing deterministic mapping of
the session's `ses_` ID. Client/provider generations identify connections,
not conversations. The server has one selected conversation for its project
folder. Selection survives restart. `ovh --new` selects a new empty conversation.

All endpoints use the existing Bearer authentication or browser sign-in.
Loopback installations may use the existing unauthenticated mode. Host and
Origin validation applies in every mode. Cookie reads require a trusted Origin
or `Sec-Fetch-Site: same-origin`; cookie mutations require the exact Origin.
Conversations from another project folder are not accessible through these routes.

| Method and route                            | Result                                                                                     |
| ------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `GET /v1/conversations`                     | `ConversationPage`, pinned first, plus `selectedId`                                        |
| `GET /v1/conversations/search`              | `ConversationSearchPage`, paged title and transcript matches                               |
| `POST /v1/conversations`                    | Create and select an empty conversation, return `ConversationSelection`                    |
| `GET /v1/conversations/{id}`                | `ConversationView`, metadata and a transcript page or window, oldest first                 |
| `PATCH /v1/conversations/{id}`              | Change the title and return the updated `Conversation`                                     |
| `PATCH /v1/conversations/{id}/organization` | Change pin or archive state and return the updated `Conversation`                          |
| `GET /v1/conversations/{id}/usage`          | `ConversationUsage`, the viewed conversation’s call time and recorded direct costs         |
| `POST /v1/conversations/{id}/resume`        | Select this conversation and prepare its voice entry point, return `ConversationSelection` |
| `DELETE /v1/conversations/{id}`             | Permanently remove this conversation, return deleted and selected IDs                      |

List and transcript reads accept `limit` (1 to 100, default 50) and the opaque
numeric `cursor` returned as `nextCursor`. An absent `nextCursor` means the page
is complete. Pass the cursor unchanged with the same filters. New activity
does not move a conversation across pages. Transcript cursors use a stable increasing entry
sequence. A transcript read can also ask for a window instead of the oldest page.
`latest=true` returns the newest entries, `before=<sequence>` the entries below a
sequence, and `around=<sequence>` a window that holds that sequence with entries on
both sides. Every window lists its entries oldest first. `previousCursor` is set
while older entries exist and goes back as `before`. `nextCursor` is set while newer
entries exist and goes back as `cursor`. Supply at most one of `cursor`, `before`,
`around` and `latest`, or the request returns 400. A window counts in `limit` the
messages shown, not stored entries: the fragments of one spoken turn are one
message, as are adjacent tool calls. A window never starts inside one of them or
with a tool result, so it holds more entries than `limit`, up to 1000. Only a
single message longer than that is split, and its rest comes with `previousCursor`.
The browser reads the newest 20 messages, loads older ones as you scroll up, and
reads the whole transcript only for export,
downloads and the file list. Creation and last activity timestamps use UTC. Titles use the first
nonempty user transcript text, normalized and capped at 120 characters, with
`New conversation` as the empty fallback. Stored titles include a
`titleSource` of `manual` or `model`. A `PATCH` body contains a `title`
string of up to 120 characters. Blank titles return 400. Renaming applies
only to the specified conversation and leaves selection and the call in place.
A name can be changed again at any time.

When starting from a blank workspace, the browser sends
`POST /v1/conversations?reuseEmpty=true`. The server reuses the selected
conversation only if no call runs in it and it has no stored title, transcript,
messages, questions, tasks, texts or files. A call that left none of these does
not count, so hung-up starts leave at most one empty conversation. A
conversation with a folder, a pin, an archive flag or its own text model is also
kept. A conversation named `New conversation` can still contain history.

Create and resume select the conversation, which ends a running call in another
one. With `unlessCallRunning=true` both answer 409 with code `call_running`
and change nothing while a call runs in the folder. A browser uses it when its
microphone is not open yet. This refusal is expected and is no error to show.

Create, resume and delete require `Idempotency-Key`. Retrying the same operation returns its
original result without repeating selection or creation. Changing the operation
under the same scope/key returns 409. As with other idempotent routes, an old
successful response describes that operation, not a fresh snapshot of later
selection. Deletion invalidates older cached responses containing the deleted
conversation. A retry of the delete itself still succeeds.

## Shown texts

A conversation can show one text beside it, an artifact. `ConversationView` and
`Snapshot` carry the open one as `artifact`, and `record.changed` reports every
opening, closing and change. `revision` counts the versions of the text. After a
change, `previous` holds the version before it and `lastEdits` the changed parts
of the text in UTF-16 code units. A transcript tool event that opened a text names it in
`artifactId`.

To pass a text on, the model writes `{{art_<ID>@<revision>}}` into a text argument of
`mcp_call`, a directly declared MCP tool, `agent_submit` or a task follow-up
(`answer` with a `task_` ID). OVH inserts the exact text of that revision in one pass,
before the journal, so tool hooks, history and approvals show what is sent. An unknown
artifact, one of another conversation, an outdated revision or anything else in double
braces that starts with `art_` fails the call with nothing sent. A repeat of a known call keeps its stored arguments.

`GET /v1/conversations/{id}/artifacts` lists every text of a conversation without its
wording, the last written one first: `id`, `title`, `revision`, `changedBy`,
`updatedAt`, `state` and `unread`. `unread` means that the
[inbox](backchannel.md#texts-on-screen) still holds a version of another sender. It
needs the browser's sign-in; a sender's credential lists nothing.

`GET /v1/artifacts/{id}` reads a text, open or closed. `POST /v1/artifacts/{id}`
accepts `{ "action": "open" }`, `{ "action": "close" }`,
`{ "action": "undo", "revision": 2 }` or `{ "action": "seen", "revision": 3 }` and
returns it. `seen` says that the change of that version was in sight on a screen.
`seenRevision` keeps the newest one. It only rises, never past `revision`, and
changes neither the text nor undo nor the read state of the inbox. Opening one closes the other
open text of its conversation. Undo restores the version before the last change,
one step only, and leaves a closed text closed. It returns 409 if the revision is
no longer the current one or there is no change to take back. `POST` on one artifact
needs the browser's sign-in.

`POST /v1/artifacts/{id}/open` with a sender's credential, or the MCP tool `artifact_open`,
shows a text of the working folder. An empty body only opens it. `at` takes the words of a
heading, or a passage that occurs exactly once, and `step` a step of the diagram, not both.
The answer is `{ "artifact_id", "revision", "state": "open", "step" }`. The text also opens
when the jump fails; `place` then says why: `text_not_found`, `ambiguous_text` with
`count`, `no_step` with the number of steps as `count`, or `view_only` for a file.

The artifact keeps the spot in `place`. `time` changes with every such request, and each
browser goes there once for each time, even while the user reads on by hand. `range` stays
until the text changes. A text that came up at a passage does not count as read in the inbox.
`step` is the step on screen. The browser's own `{ "action": "open", "step": 3 }` moves it
for every device and sends no screen anywhere.

### Step diagrams

A fenced block with the language `ovh-steps` draws a diagram in a shown text. A text draws
its first such block; further ones, and every block outside a shown text, stay code.

````markdown
```ovh-steps
{"nodes": {"you": "You", "voice": "OVH voice", "mailbox": "Mailbox", "session": "Session"},
 "steps": [
  {"title": "You say the task", "flows": ["you>voice: task"]},
  {"title": "It waits in the mailbox", "text": "Until a session takes it.", "flows": ["voice>mailbox"]},
  {"title": "A session takes it", "flows": ["mailbox>session: oldest task"]}
 ]}
```
````

| Field           | Required | Limit                                                          |
| --------------- | -------- | -------------------------------------------------------------- |
| `nodes`         | yes      | 2 to 8, in reading order; ID `a-z0-9_-` from a letter, name 40 |
| `steps`         | yes      | 1 to 12                                                        |
| `steps[].title` | yes      | 80 characters                                                  |
| `steps[].text`  | no       | 300 characters                                                 |
| `steps[].flows` | no       | 4 per step, one per pair and direction, `from>to: name` of 40  |
| `steps[].focus` | no       | nodes to bring forward without an arrow                        |
| `steps[].off`   | no       | nodes that drop out until a flow or `focus` names them again   |

A new or changed block that cannot be drawn is refused with the step and the reason, such as
`Step 3: flow "a>b" names no node "b". Nothing was changed.` A stored block that was never
checked stays code, and undo always works.

`DELETE /v1/artifacts/{id}` removes a text for good and returns `{ "deletedId": "art_…" }`.
It takes the browser's sign-in or a sender's credential, and no revision or idempotency
key: a repeat answers 404. The wording leaves the text, the artifact tool's calls, its
announcement, the transcript, the event log and the receipts of create and change, so a
retried create answers 409. A saved provider recording of the conversation is discarded.
The first transcript entry of the text stays as a tool event with `artifactDeleted` and
no title, sender or ID; a model reads only that a text was deleted. Its other entries are
marked `toolDelivery`. Both arrive again as `conversation.transcript` under their old
sequence, followed by `artifact.deleted` with `id` and `by`. The browser's event stream
reports `artifact.deleted` for every conversation of the working folder, so a viewed one
that is not selected reads its history again.

What stays: the spoken or typed conversation and summaries of it, the task or tool result
the text was copied from, copies already sent to agents or tools, the images and files it
showed, what a running provider connection or typed request already holds, and database backups and freed
pages, as with deleting a conversation. A running model keeps the text in its context until
the typed request or the call ends.

An authenticated sender with its own credential creates and changes texts, with the
[same permission as for a notice](backchannel.md#texts-on-screen). `GET /v1/artifacts/{id}`
serves it too. `POST /v1/artifacts` accepts
`{ "conversation_id": "conv_…", "title": "…", "text": "…" }`, with an optional
[`topic`](backchannel.md#topic-of-a-task-a-text-or-a-file), and returns the artifact.
`conversation_id` may be left out;
[the conversation is chosen as for a notice](backchannel.md#messages-without-a-task).
`PATCH /v1/artifacts/{id}` accepts the revision that was read with either
`"edits": [{ "old": "…", "new": "…" }]` or `"text": "…"`. All edits apply or none. A
stale revision or a passage that is missing, repeated or overlapping returns 409 with
`code`, `error` and the current `artifact`, and changes nothing. Both writes take an
optional `sender`, the name to show instead of the credential's, and an
`idempotency_key` in the body or an `Idempotency-Key` header: a repeat neither creates
nor changes anything again, also when the revision has moved on since. An unknown ID and
an ID of another working folder answer 404 alike.

For a `client`, `changedBy.name` is the name to show: the request's `sender`, otherwise
the name of the credential. The sender can choose it freely, so it is no confirmed
identity. A new text opens only when no other text is
open in its conversation and that conversation is selected or in a call. Otherwise it is
stored closed. Either way the transcript gets an `artifact_create` event with
`artifactId`, `title` and the sender as `source`.

A text shows an image of its own conversation with `![description](upl_…)`, using a
file ID from `file_upload` or an attachment. Creating or changing a text with an image
line that names an unknown file, a file of another conversation or a file that is not an
image fails with 400 over REST and as an error over MCP and for the model, and changes
nothing. Code spans and code blocks are not checked. Every other address is shown as its
description and never loaded. Replacing an image or closing a text deletes no file.

`data.received` names the last version that another sender wrote, with `revision`,
`sender` and `time`. Changes by the user and the model keep it. That version is the
text's [unread inbox entry](backchannel.md#texts-on-screen).

### Files as artifacts

A PDF, HTML, audio or video file of a conversation has one artifact. Its `data.file` names
the file with `id`, `name`, `mediaType` and `size`, and `data.text` holds only its summary:
the sender's words, otherwise the first 600 characters of the text read from the file. The
list of a conversation carries `file` too.

Audio and video are every type that starts with `audio/` or `video/`. OVH never reads what
they hold, so their summary is the sender's words or empty, and `artifact_read` returns an
empty `document`. The model learns name, type, size and those words, and is told not to
claim anything about the content. The web app plays them in the browser's own player. It
never starts by itself and cannot be started while this browser is in a call, also while the
call connects again. A call that starts stops what plays.

OVH creates it, closed, for every such file that appears in the conversation: one that the
user sent, one that came with a notice and one that an agent's result holds. Those have no
inbox entry of their own. A sender shows a file on its own with
`{ "conversation_id": "conv_…", "title": "…", "file_id": "upl_…" }` and an optional `text`
as the summary. That one has an unread inbox entry and is announced like a new text. Naming a
file again returns its artifact and announces nothing. A file of another conversation or of
another type fails with 400.

A file artifact keeps revision 1. An edit or undo returns 409 with `view_only`, and
`{{art_…@1}}` in a tool argument is rejected: the file is handed over by its ID.
`artifact_read` over MCP returns `file_id`, `name`, `media_type` and one page of the
document in `document`; continue with `offset` at `next_offset`. The bytes come from the
attachment and file routes. Files stored before this feature stay plain downloads.

`DELETE /v1/artifacts/{id}` of a file also removes its bytes and extracted text, including a
result file that an agent returned. Messages that named it keep their wording and show
`File deleted` in its place; a card becomes a line with `artifactDeleted` and
`fileDeleted`. The file ID stays taken: a repeated upload of it fails. Replays of an agent's
result file as history in stored outputs go with it. Copies that others hold stay, so an agent
that replays its own session afterwards writes such a copy again.

### HTML pages

The web app shows an HTML file as its page. The page starts when the file's sheet
opens, also when the model or another device opens it. A page that was already open
when the app loaded waits for a tap on "Show page", so that a page that never ends
cannot freeze the app after every reload. The app puts the file into an
`<iframe sandbox="allow-scripts">` as `srcdoc`, behind its own content security
policy. The file has no origin: it reads nothing of the app, its cookies or its
storage, gets no camera, microphone or location, and opens no window. The app
page sends `frame-src 'none'`, so the frame cannot navigate anywhere. A file must
work on its own: a script, style, image or font that it would load is refused.
Links do nothing, except links to a place inside the file.

This does not keep a hostile file off the network, and it cannot stop these:

- **Peer connections.** WebRTC is not covered by the policy in Chromium or
  WebKit. The first script of the frame removes `RTCPeerConnection`, but a frame
  inside the file gets a new one. A file can thereby send its own content, and
  show the IP address of the device and when it was opened.
- **Connection hints.** WebKit on Apple devices opens a connection for
  `<link rel="preconnect">`.
- **History.** In WebKit a frame inside the file can move the app back, as the
  Back button would, which can leave the app and end a call.
- **Freezing.** An endless loop can freeze the whole page in Safari, the call
  keys included. After a reload the page waits behind "Show page".
- **Imitation.** A file can draw a fake sign-in inside its frame. The head of the
  sheet, which names the sender, stays outside it.

## Choose a text model for one conversation

`GET /v1/conversations/{id}/text-model` returns the effective `model`, the
`defaultModel`, any conversation `override`, and whether the connection is
`selectable`. A missing or incompatible connection includes a `problem` and
retains the saved override so it can still be inspected and cleared.

`PUT /v1/conversations/{id}/text-model` accepts `{ "model": "gpt-6.1-terra" }`.
`{ "model": null }` restores the current profile default. Both routes require
operator access and leave conversation selection unchanged. Model choices use
the existing connection and its credentials. Unsupported connections expose
no alternative choices. A choice incompatible with the configured reasoning
effort is rejected rather than silently changing the effort. A saved choice for
the other provider rests: the connection's default applies, and the choice
returns with its provider unless a new one replaced it. A thinking level saved
without a model applies wherever the connection's model supports it.

### Reasoning effort for typed replies

`PUT /v1/conversations/{id}/text-model` also accepts `{ "reasoningEffort": "high" }`.
`{ "reasoningEffort": null }` restores the profile default. Omitted fields stay
unchanged, and at least one field is required (an empty object is rejected with 400). The response lists `efforts`,
the values the effective model supports according to the capability matrix.
`effort` is the value in use, `defaultEffort` the value without a conversation
choice and `reasoningEffort` the saved choice. Without a choice, and without a
configured effort, the provider field is omitted and the provider default applies.
A connection or model outside the matrix lists no `efforts` and rejects the choice.
Changing the model clears a saved effort that the new model does not support. The
effort applies to the next typed reply. Accepted messages keep theirs, and calls
keep their own reasoning settings.

The browser keeps a Home choice local until it prepares the new conversation.
Without a choice, starting a call or sending the first message adds no preference
write. Each newly accepted text message captures its delivery route and, for
separate inference, its model connection before entering the queue. An idempotent
retry keeps that original message even after
the choice changes or the server restarts. A new independent message uses the
latest choice. Interrupted work is not automatically repeated after restart.

The choice survives reopening and restart, applies to attachments, and changes
no shared profile, call reasoning, agent task, summary or title model. During a
call, plain text configured for direct Live delivery still uses the active voice
connection. Attachments use the conversation's independent text model. The
composer identifies these paths separately.

## Organize conversations in folders

Conversation folders are saved display labels scoped to the current working
folder. They have no effect on the working directory, instructions, tool
access, message grants, or conversation selection. A conversation may belong
to one folder. Listed conversations, history metadata and search hits include
`conversationFolder` when assigned.

| Method and route                        | Result                                                                                            |
| --------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `GET /v1/conversations/folders`         | `ConversationFolderPage`, newest created first                                                    |
| `POST /v1/conversations/folders`        | Create a folder from `{ "name": "Website" }`                                                      |
| `PATCH /v1/conversations/folders/{id}`  | Rename a folder with the same body                                                                |
| `DELETE /v1/conversations/folders/{id}` | Delete an empty folder and return its metadata                                                    |
| `PUT /v1/conversations/{id}/folder`     | Assign `{ "folderId": 1 }` or remove with `{ "folderId": null }`. Return the updated conversation |

Folder names are trimmed, limited to 120 characters and unique within the
current working folder. Folder creation and deletion require `Idempotency-Key`.
An existing name or an attempt to delete a folder containing conversations
returns 409. An unknown folder or a folder from another working folder returns 404. List folders with the same `limit` and `cursor` convention as the
conversation list. To list a folder's conversations, pass `folderId` to
`GET /v1/conversations`. The usual list spans all conversation folders in the
current working folder.

## Pin and archive conversations

Send `{ "pinned": true }` to pin a conversation or `{ "archived": true }` to
archive it. Set either field to `false` to undo that change. A request can set
both fields. Omitted fields keep their saved values. Conversation metadata in
lists, history and search includes each flag when it is true.

The normal list and conversation folders show unarchived conversations,
pinned first and newest created first within each group. Use `archived=true`
to list the archive in newest creation order. It can be combined with
`folderId`. Restoring a conversation keeps its saved pin and folder. If
another device changes the organization during pagination, refresh from the
first page to see the new order. Use the conversation ID for row actions.

Archiving only changes list visibility. The selected ID can still refer to
an archived conversation. The session, call, permissions, and work keep their
existing lifetimes and routing. A late outcome stays in the conversation that
owns it. It leaves the archive flag in place. History reads, explicit resumes,
and replies to pending questions use the same conversation and message IDs.

## Search saved conversations

Use `GET /v1/conversations/search?q=Kornblumenblau` to search titles and
visible spoken and typed contributions in the current working folder,
including the archive. The
server compares literal text without case differences, normalizes Unicode
to NFC and treats runs of whitespace as one space. Punctuation is literal.
The query accepts up to 200 characters. A blank query returns no hits.

A match contains its conversation, timestamp, kind and a short excerpt with
the matched text. A contribution match also carries the sequence of its first
saved entry, even when its text spans several entries or transcript pages.
Read the conversation by ID and use that sequence to locate the contribution.
A title match opens the conversation without targeting an entry. Reading or
searching does not select a conversation or change an active call.

Use `limit` (1 to 100, default 20) and the opaque `nextCursor` for the
same query. Results group by conversation in newest creation order, with
a title match first and contribution matches in transcript order. Conversations
can change between pages. If someone deletes a matched conversation before it
is opened, reading its ID returns 404.

## Word search for the model

The voice model and the text model find earlier talk with the tool `recall`. It is not part of
the HTTP API. It takes three to five words, and optionally a first and a last day in the local time
of the computer that runs OVH. It searches the spoken and typed words of the user and the model and
the shown texts of the conversations in this working folder, including the archive. Files, task
results, notices and tool calls are left out. `status` covers open work and the inbox.

A word also matches the start of a longer word, and case, umlauts, accents and `ß` or `ss` make no
difference. A common ending is cut off first, so `Dächer` finds `Dach`. Any of the words can match.
Sections of about 900 characters come back ranked by BM25, ten at a time with `nextOffset` for the
next ones. Each names its conversation, time and speakers. A section of a text that another sender
wrote names that sender and is marked as external content. Hits are candidates: the model is told
to say that it found nothing when none answers the question.

The index is SQLite FTS5 in memory. The first search after a start builds it. Each search first
brings it up to the stored state, so new words are found and deleted conversations and texts are
gone. A search from a conversation leaves out its newest words of the user and what followed, which
are the question itself.

A `recall` result is handed to the model and not stored, like one of `status`, so deleting a
conversation or a text leaves no copy behind.

An explicit `profile.tools.enabled` list offers `recall` only when it names it. Adding an agent in
Settings writes it there with the other tools of OVH; connecting a session does not.

## Optional topic titles

The text model of the voice provider names each conversation: `gpt-6-luna`
with GPT-Live and `gemini-helium` with Gemini Live, both with the voice API key.
The model is fixed, so its price and context window are known. Model titles are
on by default. Set `profile.conversation_titles = false` or switch them off in
Models settings to use the local title. The model names the topic, so greetings
and audio checks need no word list: an empty answer means there is no topic. The
title request uses the profile language, sends no tools and never retries.
`profile.summary.maxUsdPerHour`, when set, covers titles too. GPT-6 Luna runs
without reasoning and with at most 128 output tokens. Gemini Helium uses
`minimal` thinking, at most 1,024 output tokens and no implicit cache write.

A call gets one title request after it ends, by hangup, a limit, the provider,
a closed tab or a switch to another conversation. A reconnect does not end the
call, and neither does a server restart: a resumed call is named at its real
end, a call that is never resumed gets no title. The request samples the whole
call, spoken and typed, from its start to its end: with each answer cut to
120 characters. A short call is then sent whole, a longer one as six slices of
300 characters.
A call without words from the user sends no request. The answer replaces an
earlier title from a model. After an empty, failed or unknown answer the
previous title stays, and the next call asks again. A call that another device
takes over without resuming it is named from the part after the takeover.

A conversation that is only typed is named after a substantive exchange, with
a bounded sample of that exchange. An empty answer leaves the single attempt
open for the next exchange. A failed or unknown request consumes it and is not
retried. While a call runs, typed answers send no title request. Opening a
conversation does not generate a title.

A manual title always wins, also over a pending model response, and survives
restart. The voice connection is independent of title requests.
The conversation usage view and `ovh usage` report title requests under the
`title` source, including measured tokens, estimated amounts and unknown outcomes.

## Conversation usage

The operator can read usage for a conversation in the current working folder
without selecting it or making a provider request. The response includes
totals across all its journal receipts. It contains no receipt details or
usage from another conversation. The installation-wide `ovh usage` command
reports a separate total for its requested period.

`time.durationMs` sums recorded calls, including the current call through the
latest observation. `time.active` tells the client when it can advance the
display between reads. The total excludes time between calls. A valid reconnect keeps
the same call and confirms the intervening elapsed time. A takeover without
a valid resume starts a new call. When a call loses its client or the process
exits without confirming the end, the report keeps the recorded time and
sets `time.complete` to false. Old conversations can also have incomplete
time when earlier boundaries were pruned. A valid resume after process loss
keeps the call identity and continues from its last known duration. The
unobserved interval stays marked as incomplete. These measurements are independent
of provider sessions, provider usage seconds and safety-limit timers.

`costs.knownUsd` is the sum of available operator-paid amounts in US dollars.
A recorded zero is valid. A null value means no direct amount is available.
`costs.complete` is false when usage collection started after the
conversation was created or any recorded direct or unknown billing route
has a gap. Each group identifies its provider and model where
known, source, payer, execution route, and available pricing basis. The
source is an open string so clients can retain amounts and billing routes
when a new kind of usage is recorded.
`measured` identifies the observed counters so absent measurements can be
distinguished from zero. Usage billed separately by an agent is shown under
its own route and excluded from the direct estimate. Reported usage is
separate from a price estimate. Provider usage can arrive after hangup.

GPT-Live active seconds use the recorded rate for the priced model.
WebRTC standby is flagged when observed without a metered amount.
Gemini Live 1 applies its standard rates to supported,
classified tokens. Gemini Live 1 prices cached input at its cached rate when
the report classifies it completely. The estimate can omit unclassified or
thought tokens and, on other reports, the input of a report with cached tokens.
A final usage gap remains when the provider supplies no final reading.

## One action from a voice button

The UI makes one REST call to
`POST /v1/conversations/{id}/resume`, with an idempotency key. The response has
`conversation`, `snapshot` and `audio`. This also works for a conversation that
contains only typed entries. No separate session-create or session-select call
is needed.

After microphone permission, open `audio.url` as a WebSocket on this origin,
using `audio.protocol`, then send `audio.hello`. GPT-Live and Gemini Live use
WebRTC, so the returned hello includes `rtc`; continue the existing SDP
negotiation. Add `timeZone`, an IANA name such as `Europe/Berlin`, to the hello so that the model
gets your local time. Without it, it gets the time of the server's zone. For Gemini Live also forward the data channel that
`rtc.offer_requested` names, as described in the
[runtime contract](runtime-contract.md#forwarded-data-channel). Microphone permission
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

## Transcript and live updates

Entries include stable `sequence`, `conversationId`, UTC `time`, `role`, `text`,
`origin` and `hearing`. `origin` is `voice`, `typed` or `agent`. Optional
`attachments` contain image/file reference metadata. `typedMessageId` links a
typed user input and its assistant answer to their durable processing status.
The message's optional `finish` preserves the text model's completion reason.
`finish: limit` leaves the message `interrupted`, retaining its partial `response`.
The conversation view shows a short incomplete-answer hint beneath that response,
including after history reload. This is separate from audio playback evidence.

Runtime announcements carry optional `kind: input_request` or `kind: task_notice`.
Their `text` is the readable question or task status, never the serialized runtime
record. `requestId` links an input request and `taskId` links its task when known.
Both retain `messageId` for delivery tracking. Ordinary entries can omit `kind`.
An external question retains its `messageId` for `answer`; new entries
also include the underlying `requestId`. The current request state determines
whether an older question still accepts an answer.

Optional `toolEvent` metadata describes a tool call, tool result, delayed task
reply, background agent start or agent result. It includes the tool and state,
and may include a source and expandable detail. `waiting_reply` means the remote
server acknowledged the tool call and its final reply is pending.
`toolEvent.callId` identifies the journaled call across its request, receipt and
reply. `toolEvent.title` is the background agent's task title. Match agent
submissions to their results through `taskId`. The conversation view updates
the existing row when a result arrives and shows a delayed reply's readable
`text` below that row.
Entries with `toolDelivery: true` track delivery of a result already represented
by its tool event. Clients can omit that duplicate from the conversation view.

The voice model can fetch saved outcome references and open questions on
request through [the conversation recap](backchannel.md#ask-what-happened-while-you-were-away).
This keeps an undelivered result in the conversation even if a later call
never asks for it. Reading the recap records no playback receipt.

`hearing: received` means the runtime received user input. `uncertain` means
there is no complete playback evidence. Voice assistant text and agent results are
initially stored as uncertain. Current voice adapters report no audio range for
an answer, so voice entries stay `uncertain`. Stored history can contain
`interrupted` or `played` from earlier versions. There, `interrupted` means an
answer was cut off before its playback was confirmed, and `played` means
uninterrupted device rendering through the end of its audio range. The stored
text can run ahead of what was audible.
See [GPT-Live playback evidence](live-capabilities.md#gpt-live-playback-evidence).
Text answers without a call use `received` when the runtime stores them. The
contract reserves `heard` for full content and playback evidence. Agent message
delivery has three stages (handed off, accepted by the model, interrupted) and
does not use this field.

The existing `/v1/events` stream publishes `conversation.transcript` with the
same `TranscriptEntry` returned by REST. The existing `record.changed` events
publish agent status. Cookie streams follow the selected conversation, remain
scoped to it, and preserve authentication expiry and bounded replay. Bearer
streams retain their existing global event behavior. Every event carries its
own session ID, so a client can route events already queued before selection.
Title changes emit `conversation.title` with updated conversation metadata,
including for a different conversation in the same folder. Every other change to
what the conversation and folder lists show emits `conversations.changed`
without content: creating, deleting, pinning, archiving or moving a
conversation, creating, renaming or deleting a folder, and a changed opening
title of a conversation nobody has named. It is recorded with the change, once,
and not at all when a request changes nothing. A rename, pin, archive or move
repeated with its `Idempotency-Key` answers with the first result and leaves
later changes alone. Read the lists again on it.
A saved setting emits `config.changed`, which the operator stream also
delivers from other conversations of the folder. It covers the voice settings,
sounds, call limits, approvals, tools and agents, MCP servers, client tokens,
API keys and their checks, update checks, reloaded rules and skills, a
conversation's text choice and the outcome of a reasoning change during a call.
A write that changes nothing emits nothing. Its `fields` name what changed.

Selection emits
`conversation.selected`; a fresh snapshot and conversation read
recover state after an expired event cursor.

Transcript storage is independent of summary journal compaction and event
retention. Saved transcripts and the current conversation summary remain
available after the runtime reopens the database.

## Agent lifetime and deletion

Message IDs and task IDs resolve their owning runtime independently of the
selected conversation, with the original principal check. Retry keys are scoped
to the project folder, principal and operation, so a selection change cannot
create another ask or notification.

New agent notifications and questions follow that principal's unfinished tasks
or open questions. Completed tasks alone never bind later messages.
An unbound principal uses the selected conversation. When a principal has tasks
in several conversations, callers must supply `task_id` or `conversation_id`.
Otherwise the request returns 409 instead of guessing. A supplied task must
be open and belong to the authenticated principal for a new message. These
optional fields work on REST and MCP. Notifications and questions enter their
owning transcript even while its voice connection is inactive, then become
available when it resumes. Spoken external notices and questions accepted after
hangup are eligible at the start of the next call in that same conversation.
`betweenCallMessagesSpoken` defaults to true in `[profile.live.adapters.<adapter>]`
and can be changed through the Live settings API. Each call reads its selected
profile's value at delivery time. With false, those messages remain available on request as before.
Silent notices keep their priority. Internal result and status announcements
remain on request. Receipt starts no call or model output. Expired, superseded,
withdrawn and explicitly deferred notices are not automatically spoken. Retries
keep their original message and destination, and answers bind to the exact
question. Delivery attempts still distinguish handoff, acceptance and playback.
A verified task ID stays with each message and
transcript entry. For a question, this link identifies its subject while its
message ID identifies the reply destination. The question keeps its own
lifetime. See [the back-channel contract](backchannel.md#voice-presence-and-conditional-delivery)
for existing client behavior and retries.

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
the conversation runtime, its questions and the original retry receipts
available.

For accepted `agent_submit`, `ask` and `notify` requests, deletion keeps only
the scoped idempotency key and a marker. Retrying under that key returns HTTP
409 in REST or a JSON-RPC error in MCP, including after a server restart. The
marker holds no request content or cached result. Use a new key to submit new
work or send a new message. Conversations deleted by earlier versions left no
such markers, so the server cannot recognize retries for those requests.

Inactive runtimes are released once they have neither unfinished tasks nor open
questions, including when their last background task finishes. Later ID lookups
or voice selection reconstruct them from durable state.

Offline unit and loopback tests cover pagination, authentication,
selection, real audio restoration, typed history, background completion,
call-end events, durable deletion and restart. They require no paid provider.

Known residual risk: if replacement runtime initialization fails after deletion
commits, the deleted conversation can remain selected in memory until restart.
The durable selection already points to the empty replacement. Restart restores
that selection. The deleted conversation's content stays deleted.

## Typed messages and attachments

`POST /v1/conversations/{id}/messages` accepts JSON with `text` and optional
`attachments`, an array of uploaded `upl_` IDs, and `timeZone`, the IANA name of your zone for
the local time that the model gets with this message. The stored message does not keep it.
Supply `Idempotency-Key`.
At least text or one attachment is required. Text is limited to 32,000 characters.
The server immediately returns a `TypedMessage` with its `txt_` ID, conversation,
input and state. A retry returns the same ID with its current state. Changed
content under the same principal, conversation and key returns 409.

Read `GET /v1/conversations/{id}/messages/{message}` for the current state.
States are `queued`, `running`, `delivered`, `completed`, `failed` and `interrupted`.
Running messages can include the text received so far in `response`. Completed
messages include the final `response`. Failures include `error` and retain any
text already received.
`delivered` means the live transport accepted the text. A spoken answer arrives
as an ordinary voice transcript.
`conversation.message` events publish these changes through `/v1/events`.
The existing `conversation.transcript` events publish the user input and answer.
Transcript sequence fixes their order relative to speech. Processing is serial
within each conversation and continues across selection changes. Deletion
returns 409 while typed work is unfinished. Restart marks unfinished work
`interrupted` without repeating a potentially executed effect. Send a new key
to explicitly continue after inspecting the previous result.

Without a call, the text model answers without opening audio. It is the text
model of the selected Live adapter, on the same credential.
GPT-Live in Responses mode uses `responsesModel`, `responsesEffort` and its Live
credential for the separate OpenAI Responses request. Gemini Live uses
`gemini-helium` with its Live credential. Leaving the effort unset uses the
provider default. No request goes to the other provider. While a call is active,
a change to the selected adapter takes effect for typed messages after the call ends.

The composer shows the model that will handle separate text inference. It
offers model and effort choices when the selected adapter supplies that model
and lets OVH change it. Without an adapter setting for the text model,
`modelRoles.typed.choices` lists the models. `GET /v1/settings/live` reports this route in
`typedInput`, including whether the adapter can accept plain typed text
directly during a call. If the route needs a text model and there is none, the composer
says that the adapter has none and disables sending. The message API reports the
same explanation if a client submits anyway.

A live adapter that accepts text directly can accept a plain typed message
during a call. Acceptance binds that route to the current call. Processing waits
for that same call's connection to become ready, including a valid reconnect.
If the call ends before delivery, the message becomes `interrupted`. It never
falls back to separate inference or moves to a later call. A message accepted
for separate inference keeps that route even if a call starts while it is queued.
Separate text inference uses the core effect gate
and existing hooks, tool policies and agent permission requests. During a call,
typed tool calls use the policy selected when the call began.

Typed text is no spoken confirmation. The text model can prepare a cancellation or
the switch to automatic approval and send a follow-up to a running task. It cannot
answer a question, permission or confirmation: its reply points to the app, where
the pending request has its buttons. Its instruction for tasks is
`profile.strings.typed_task_instructions`, calls use `agent_task_instructions`.

A typed tool call to an MCP Tasks server requests a task like a voice call does.
The delayed reply appears in the conversation that sent the message, also after a
restart, and starts no model turn and no call. The next typed message includes it
as external context with its server, tool and call ID. A completed model turn
marks that inbox result read.

During a GPT-Live call with Responses delegation, OVH queues the typed text as a
user message for the backend model and runs it, so it can use tools as for a spoken
request. A running response and open tool results come first. The voice model gets the
text as context and speaks the backend's answer. Messages with attachments, and every message with
`typedInput = "text-model"`, go to the text model. Its answer joins the voice
session as the assistant's own context.

During a Gemini Live call, OVH sends plain typed messages directly as live
text. It waits up to five seconds for the provider during setup or reconnection.
Gemini handles its response as part of the call. Messages with attachments go to
the Gemini text model. The text reply appears in the thread.

GPT-Live reports `imageInput: false`. Images always go to the text backend,
including during calls. OVH does not send an undocumented image event to the
voice model. The official [typed-input guide](https://developers.openai.com/api/docs/guides/live-delegation#accept-typed-input)
documents context append for typed input. The [GPT-Live model card](https://developers.openai.com/api/docs/models/gpt-live-1.1)
marks direct image input unsupported. These were checked on 2026-12-12.

Upload a file with `POST /v1/conversations/{id}/attachments`, using
`Idempotency-Key` and JSON `{ "name": "photo.png", "mediaType": "image/png",
"data": "<base64 bytes>" }`. The response contains `id`, `conversationId`,
`reference`, `kind`, `name`, `mediaType` and decoded `size`.
`GET /v1/conversations/{id}/attachments/{attachment}` returns the bytes with
attachment disposition and `nosniff`. It uses the same authentication and
Origin rules. Another conversation cannot reference this upload. A missing
attachment, including one whose content was removed after a successful
availability check, returns HTTP 404. Denied file access returns HTTP 403.

Add `includeAttachmentStatus=true` to `GET /v1/conversations/{id}` to annotate
local attachment references in the returned transcript page. The optional
`availability` field reports `available` or `missing` at read time. If the
check cannot confirm either state, `availabilityIssue` reports `forbidden`
for denied access or `unavailable` for other storage failures. This check
uses filesystem metadata and read permissions without opening the attachment.
References outside the requested conversation have neither field.

The browser's **Texts and files** view lists the [shown texts](#shown-texts) first.
For files it uses these pages and groups exact references
while retaining links to each contribution. Equal filenames do not group
uploads. Only recorded attachment references appear in the view. Text paths
and links in ordinary replies do not add files. The view fetches file content
when the user requests a download. When a refresh fails, the view identifies
the last known status and offers to check again.

Files actually embedded in the current answer from an Agent Client Protocol
(ACP) task appear on its result contribution. Each download reads the
recorded content from that task, even when two tasks used the same resource
URI. The server does not dereference resource links. Replayed history,
internal thoughts and paths in text do not contribute result files.

`GET /v1/conversations` reports these limits as `attachments`, so that the
browser can refuse a file before uploading it.
`profile.attachments.maxBytes` defaults to 20 MiB per file.
`profile.attachments.maxPerMessage` defaults to 10. Every file type is accepted.
`profile.attachments.mediaTypes` limits uploads to the types it names, and omitting it
turns the limit off. Only PNG, JPEG, GIF and WebP show as pictures; any other image,
HEIC for example, is a file to download.
Encoded request bytes and decoded file bytes are bounded. The server stores
files below its local state directory, under generated conversation and upload
IDs. Supplied filenames are metadata. Conversation deletion removes the files.

The server reads the text of a PDF or HTML file when it arrives, locally and
without a model call, and keeps it beside the file. PDF text carries page marks
such as `[Page 3]`. HTML becomes Markdown without scripts, styles and embedded
data. The upload request answers after the text is read, at most about 20
seconds later. A scanned, broken or encrypted file, or one that takes longer,
is stored without text. The upload itself never fails for that reason.

The text model receives image bytes accompanied by an external envelope.
An image rejected by the text provider produces a visible error.
An `agent_submit` tool call can include `attachments` with upload IDs.
OVH resolves them only within that conversation. ACP receives image content
parts or embedded file resources. Builtin agents receive the same model
attachment parts. No attachment becomes a trusted profile instruction.
Text documents, including JSON, enter the model as quoted external text. Files
whose type the text endpoint takes go out as native content parts, as the
[file matrix](live-capabilities.md#attached-files) lists them. For HTML the model reads the extracted
text described below instead of the markup. Other binary formats enter as external
resource metadata with an `agentAttachmentId`, allowing the backend to delegate
the actual bytes through `agent_submit`. The model is told that it cannot hear,
see or open such a file, and the message still goes out. The input row marks such a
file with "Model can’t read it". Inspecting such files requires a
suitable configured agent. Provider limits and file-format support still apply.
