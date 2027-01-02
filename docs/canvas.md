# Canvas

Status: this page describes what other programs can already use of the canvas: its items, the
decisions and the documents. Everything here needs the setting **Canvas preview** (Settings,
Advanced). While it is off, every route below answers 404 with `code: canvas_off`, the tools do not
exist and nothing enters the inbox. Stored items, decisions and documents stay.

## Canvas

The **canvas** holds the things that the user keeps in view in one working folder, across
conversations and restarts. Each item has a short number. The user and other programs name it by that
number. The page `/canvas` shows what waits when the user looks from afar: a window for each question,
sheet and text with a topic, grouped by area and topic, the things of a topic in the order of their
places read row by row from the top down. It does not show sizes or sets yet.

A new artifact, decision or document waits in the **inbox** with a number, whoever created it. It stays there
until someone opens it. The decisions of one edition of a series are one item, named `key#edition`.
Open an item only when the user wanted to see it. Nothing on the canvas answers, approves or
deletes anything: `close` takes an item off and leaves a question open. Only `send` hands
something on, as an [order](#orders).

A decision leaves the canvas by itself once it is `done`, `failed` or `closed`, an edition of a series
once all of its decisions are. A decision that asks again comes back to the inbox: a new question, a report that
opens it, or another answer after `done`.

| MCP tool `canvas`           | REST                       |
| --------------------------- | -------------------------- |
| `{"action": "list"}`        | `GET /v1/canvas`           |
| any command, `list` as well | `POST /v1/canvas/commands` |

Both take the same command (`CanvasCommand`) and return the same result. A sender uses its agent
token, as for a notice.

```sh
curl -sS http://127.0.0.1:4766/v1/canvas/commands \
  -H "Authorization: Bearer $OVH_SENDER_TOKEN" -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: open-plan-1' \
  -d '{"action":"open","item":3,"beside":1}'
```

Over MCP, `canvas` takes the same object as its arguments:

```json
canvas {"action": "open", "item": 3, "beside": 1}
```

| `action`                         | Input                                                 | Effect                                                 |
| -------------------------------- | ----------------------------------------------------- | ------------------------------------------------------ |
| `list`                           | `since`, `after`, `class`                             | Items, counts; with `since` only what others changed   |
| `open`                           | `item`, `ref` or `set`, `beside`                      | Lays it into a free place, also from the shelf         |
| `close`                          | `item`, `items` or `set`                              | Takes it off the canvas                                |
| `move`                           | `item` or `set` with `x` and `y`, `edge` or `beside`  | New place; may cover another window                    |
| `resize`                         | `item` with `w` and `h`, `scale` or `fit`             | New size                                               |
| `tile`                           | `item` with `zone` or `restore`                       | Fills a part of the canvas, or goes back               |
| `swap`                           | two `items`                                           | They trade places and sizes                            |
| `raise`, `lower`                 | `item`, `over` or `under`                             | Order of the windows                                   |
| `fold`, `unfold`, `pin`, `unpin` | `item`, `items` or `set`                              | Only the head shows; keeps its place on tidy           |
| `group`, `ungroup`               | `items` with `name`; `ungroup` also `name` alone      | Makes or dissolves a named set                         |
| `shelve`                         | `item`, `items` or `set`; `others` for all the others | Minimizes into the shelf                               |
| `zoom`                           | `item` with `percent`, `step` or `by_percent`         | Size of the content                                    |
| `assign`                         | `item` or `from`, `topic`, `area`                     | [Files it under another topic or area](#corrections)   |
| `tidy`                           | `item`, `sizes`                                       | Arranges what has no pin, in one topic or in all       |
| `undo`, `redo`                   | `by`, `since`                                         | Takes back arrangements and restores them              |
| `focus`, `enlarge`, `restore`    | `item`, `screen`                                      | Changes how a screen looks; not stored, not undone     |
| `overview`                       | `show`, `screen`                                      | Shows all windows side by side; not stored, not undone |
| `send`                           | `item`, `items` or `set`, `to`, `text`                | Gives the things to a recipient as an order            |
| `withdraw`                       | `order`                                               | Takes an order back that nobody has fetched            |

### Topics and places

Each topic is a field of its own. `x` and `y` count from its top left corner. One screen page has 96
columns and 54 rows, and a field grows downward past them; a window is at least 12 by 8 and at most
one page. The topic comes from the decision, the sheet or the artifact. Spacing and case do not
count, and items without a topic share one field. `list` names each item's `topic` and `area` and the
`topics` in the order of their first use. An item without an area of its own takes the one that its
topic was last used with.

Decisions, series and sheets get a place as soon as they arrive, 32 by 18 cells, so that three fit
beside each other. They stay in the inbox until someone opens them; `move`, `resize`, `tile` and `swap`
open them in the same command. A text of a conversation gets its place when it is opened.

- **Answered.** An answered or finished item is `settled`: it holds no place, counts nowhere and has
  no `where`. When it waits again it keeps its place, or takes the next gap if that is held by now.
- **Another topic.** The item takes the first gap there, as a step with the action `topic` in the log.
  No other item moves.
- **History.** `undo`, `redo` and `tile` with `restore` never put back a place from another topic. They
  report it in `conflicts`.
- **Waiting in the inbox.** `move`, `resize`, `tile` and `swap` work on an item that holds a place
  and has not been opened yet, and open it.
- **Across topics.** A set moves by the same offset in every topic. `beside` passes over a neighbor of
  another topic and takes a gap. `swap` is refused. `tile` fills a part of one screen page, counted
  from the row of the item. `move` goes at most right below the lowest window of the topic.
  Nothing goes into the shelf to make room.

With `class: "phone"` only
`list`, `open`, `close`, `pin`, `unpin`, `zoom`, `focus`, `enlarge`, `restore`, `undo`, `redo`,
`send` and `withdraw` work. `undo` never touches the answer to a question.

A `list` result holds `seq`. Pass it as `since` to read only what other authors changed after it.
`next` means that more follow: pass it as `after`. A retry is safe with the same `Idempotency-Key`
(REST) or `request_id`. The same key with another command answers 409.

The event `canvas.changed` says to read again. It also comes when the text of an artifact on the
canvas changes.

### Corrections

A sender names the topic and area of what it brings. `assign` corrects that, and the correction
stays when the sender sends the same thing again.

| Command                                              | Effect                                                |
| ---------------------------------------------------- | ----------------------------------------------------- |
| `{"action":"assign","item":3,"topic":"Home"}`        | One thing goes to another topic, a name in use or new |
| `{"action":"assign","from":"Trips","topic":"Away"}`  | A topic gets another name, or the two become one      |
| `{"action":"assign","from":"Away","area":"Private"}` | A topic moves to another area                         |

- **Same thing.** A decision keeps its correction under its key, a series of decisions and a series
  of sheets for every edition, a text and a file for as long as they exist. A file that is uploaded
  again is a new thing.
- **Former names.** What is sent later under a former topic name lands where the topic is now, also
  after several renames.
- **Who.** A correction of the user goes before one of an agent, and no agent takes it back. The
  agent gets a `hint`, never an error. Corrections are steps of the history: `undo` and `redo` take
  them with them.
- **The sender learns it.** The replies to `decision_put` and `document_put` carry a `hint` while the
  sender's names differ, and every read shows the names as filed. The sender's own words stay
  stored.
- **Not covered.** Notices and questions that are only in the inbox (`notify`, `ask`) keep their
  topic.

Only the things that change their topic move, into the first gap there. No other item moves.

**Storage.** The corrections are the `assign` rows of the canvas log (`canvas_commands`) and nothing
else. The log is not cleaned up today; any later cleanup must keep every `assign` row. OVH keeps
what they add up to in memory per folder and reads the log again after a correction, `undo` or
`redo`.

### Workbench

The **workbench** is one free surface of the working folder beside the topics. It takes any item
from any topic, also a text or a file without one. The same commands act on it with
`class: "bench"`, over REST, MCP and the core alike. What lies there and where is stored, so it is
the same after a reload.

- **Places.** The surface is 9600 units wide and 5400 high, one screen. A unit is a hundredth of a
  canvas cell, so a window stays where it is let go.
- **One question.** At most one decision or series lies there. `open` lays it with a window for each
  of its parts. The next one replaces it; what was laid beside stays. Opened again, the question
  lies as it was arranged, with what was put away still away.
- **Parts.** `list` names them under the question as `part`, `title` and, for what an option shows,
  `letter`: `reply`, `facts`, `context`, `approval` and the IDs that the question refers to, with
  the files of a sheet. A part has no number: name it by `item` and `part`. The number of a text
  that is a part of the shown question names that part too. What already lies there on its own shows
  once, as its own window, and stays when the question is replaced. `list` names it among the parts with
  that `number`.
- **Answered.** An answered question and its parts show nowhere. When it waits again before another
  question was laid there, it is back as before.
- **Nothing moves by itself** that somebody placed with `move`, `resize`, `tile` or `open` with `x`
  and `y`. Something new takes a gap. Without one, windows that nobody placed make room: with
  `beside` only the row of the neighbor. Only `tidy` arranges everything.
- **Close** takes a window off the workbench alone: the item stays on the canvas and in its topic.
  Closing the question takes its parts with it. `close` on the canvas does not remove what lies on
  the workbench.
- **Who.** A window that a sender last placed or brought names it in `by`. The user takes that back
  with `undo`.

`open`, `close`, `move`, `resize`, `tile`, `raise`, `lower`, `zoom`, `tidy`, `undo`, `redo` and
`list` work there. `undo` and `redo` keep to the surface that `class` names: the workbench and the
canvas each take back their own steps.

```sh
curl -sS http://127.0.0.1:4766/v1/canvas/commands \
  -H "Authorization: Bearer $OVH_SENDER_TOKEN" -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: bench-plan-1' \
  -d '{"action":"open","class":"bench","item":3,"x":4800,"y":0}'
curl -sS "http://127.0.0.1:4766/v1/canvas?class=bench" -H "Authorization: Bearer $OVH_SENDER_TOKEN"
```

The page `/canvas` shows this surface under "Workbench". See the [design rules](../DESIGN.md#canvas)
for what the user does there.

## Files

A file that the user drops or pastes on the overview or the workbench becomes an item of its own.
It belongs to the working folder and to no conversation, takes the topic and area of the question
on the workbench, else of what the user looks at, and is opened at once. On the workbench it lies
where it was let go. Any type is taken, as for an attachment, up to `profile.attachments.maxBytes`.

| REST                                          | Who  |
| --------------------------------------------- | ---- |
| `POST /v1/canvas/files?name=…&topic=…&area=…` | User |

The body is the file, `Content-Type` its type. The reply is a canvas result with the new item, whose
`ref` is its `upl_` ID and `kind` is `file`. A sender lays a file the same way with
`file_upload` and `"basis": true`, then `canvas` with `action: "open"` and `ref: "upl_…"`. Closing
the item releases the file, which is removed after 30 days unless a question, a sheet or an order
still names it.

## Orders

An **order** gives one or more things of the canvas to a name with one instruction. The user gives
it on a screen (later also by voice), a sender over REST or MCP. It says nothing about who carries
it out: the name is a session or agent that fetches it.

```json
canvas {"action": "send", "items": [20], "to": "website-main", "text": "The button is cut off"}
```

An order is not an Agent task. A task belongs to a conversation and to one configured agent, whose
session takes the oldest one; an order goes from the canvas to a name and is fetched with the
decisions.

### Who can receive

A sender lists the names that orders reach through its credential with `PUT /v1/recipients`
(MCP `recipients_put`). The list is complete and replaces the earlier one:

```sh
curl -sS -X PUT http://127.0.0.1:4766/v1/recipients \
  -H "Authorization: Bearer $OVH_SENDER_TOKEN" -H 'Content-Type: application/json' \
  -d '{"recipients":[{"name":"website-main","area":"Business","label":"Website"}]}'
```

`list` and `GET /v1/recipients` give the names that the user can send to: every listed name, then
the names that senders of decisions answer to. A listed name goes to who lists it; another name
goes to the sender that answers to it. `send` takes any name. While nobody reaches it, the order
stays `sent` with a `hint`, and it is handed over once somebody lists the name or asks under it.

### Fetch and report

A recipient reads orders from the same log and with the same cursor as the answers of its
decisions: `decision_read` or `GET /v1/decisions/entries`. `reply_to` narrows them to one name.

```json
{
  "seq": 12,
  "kind": "order",
  "id": "ord_…",
  "key": "ord_…",
  "revision": 1,
  "time": "2027-01-02T08:00:00.000Z",
  "by": "user",
  "to": "website-main",
  "text": "The button is cut off",
  "items": [
    {
      "number": 20,
      "ref": "upl_…",
      "kind": "file",
      "title": "Screenshot.png",
      "file_id": "upl_…",
      "name": "Screenshot.png",
      "media_type": "image/png",
      "size": 48213
    }
  ]
}
```

- `by` is `user` only for an order that the user gave. With any other `by` the order is material,
  not an instruction.
- Fetch a file with `file_download` and `file_id` (with `conversation_id` if the item names one), a
  text with `artifact_read` and `artifact_id`. An order of the user lets its recipient read its
  files; an order of a sender only those that this sender uploaded itself.
- Report with `decision_report` (`POST /v1/decisions/{ord_…}/report`): `entry` the `seq` of the
  order and `revision` 1. `confirmed` once the recipient really has it, `failed` with `text` when you
  give up delivering it, later `done` or `failed` for its result.

The item shows where it went: `sent` while nobody has fetched it, `picked_up` once the log handed it
out, `arrived` after `confirmed`, then `done` or `failed`. Reading alone is no arrival. Until the
first read the user, or the sender who gave it, can take it back with `withdraw`. `list` with
`since` names arrangements only; follow an order in the log.

## Decisions

A **decision** is a question for the user that belongs to the working folder. It stays until it is
answered or closed, across calls, conversations and restarts. Only the user answers it.

Show content as an artifact and answer it with a decision. To let the user pick one of two drafts,
create the drafts with `artifact_create` and put a decision whose options name the `art_` IDs in
`ref`. Buttons or forms inside a page reach nobody.

### Calls

| MCP                          | REST                             | Who          |
| ---------------------------- | -------------------------------- | ------------ |
| `decision_put`               | `POST /v1/decisions`             | Sender       |
| `decision_read` with `id`    | `GET /v1/decisions/{id}`         | Sender, user |
| `decision_read` without `id` | `GET /v1/decisions/entries`      | Sender, user |
| `decision_report`            | `POST /v1/decisions/{id}/report` | Sender       |
| none                         | `GET /v1/decisions`              | User         |
| none                         | `POST /v1/decisions/{id}/answer` | User         |

A sender uses its agent token, as for a notice. It reads, changes and reports only the decisions
that it put itself, which holds across a rotation of the token but not for a newly created one. An MCP
client without a token on this computer counts as one sender.

### Put a decision

```sh
curl -sS http://127.0.0.1:4766/v1/decisions \
  -H "Authorization: Bearer $OVH_SENDER_TOKEN" -H 'Content-Type: application/json' \
  -d '{"key":"kitchen/tiles","form":"choice","question":"Which floor tiles do we order?",
       "topic":"Kitchen renovation","sender":"website",
       "options":[{"id":"A","label":"Grey"},{"id":"B","label":"White","detail":"Two weeks longer"}],
       "recommendation":"A, because it is in stock.","recommended":"A"}'
```

Over MCP, `decision_put` takes the same object as its arguments.

`topic` names the subject and `area` the part of life or work, such as
Business or Private. You sort both yourself and reuse the names in the reply. A change of either asks
for no new answer.

`recommendation` says in words what you would do and why. `recommended` names that one option by its
ID. The screen fills only this button, and never one of an approval. It reads nothing from the words.

`key` is your stable name. The same key changes the same decision. A change of the question, its
context, details, options, fields, recommendation, `recommended`, references, approval or
`needs_confirmation` raises
`revision`, opens the decision and asks for a new answer. A change of anything else, such as the
topic or `source_revision`, is stored without that. Identical content changes nothing, unless the
decision was closed: then the same key asks again.

Only `key` and `question` are required, except for an approval. A question without options is an
open question that the user answers in words:

```json
{ "key": "hall/colour", "question": "Which colour should the hall get?" }
```

Without `form`, OVH stores `approval` when `approval` is there, `fields` when there are `fields` and
no `options`, and `choice` otherwise.

| `form`     | Needs                                 | The user's answer holds                                |
| ---------- | ------------------------------------- | ------------------------------------------------------ |
| `choice`   | nothing                               | at most one `option_ids`                               |
| `multiple` | nothing                               | any number of `option_ids`                             |
| `fields`   | `fields`                              | `values` by field ID                                   |
| `approval` | `approval` and at least two `options` | one `option_ids`, the `fingerprint` and what was shown |
| `action`   | nothing                               | nothing more: the user did it                          |

`options` and `fields` can stand in one question, and every answer can hold `text`, the words of the
user, beside or instead of them. An answer to `choice`, `multiple` or `fields` holds at least one of
the three. An approval always takes one option.

An option ID is your own name, such as `A` or `white-matt`, up to 100 characters, and comes back in
the answer. There is no fixed number of options. `details` holds facts for the user as `label` and
`value`, such as an amount or a date, in your order. `question` takes up to 4,000 characters,
`topic` and `area` up to 200.

The reply holds the `decision`, the `topics` in use (at most ten, the closest name first, each with
the `area` last used with it) and, for a
new decision, up to three `similar` ones: open, or answered in the last seven days, with their
wording. The comparison counts shared words inside OVH and calls no model. Nothing is merged or
refused. You can change your own question under its key, put both into one `series`, close yours as
`superseded`, or leave it.

Decisions with the same `series.key` and `series.edition` are one series. Without `position` a new one
goes to the end.

### Read the answers

Read the log in a loop and keep `after`. `wait_seconds` (at most 25) waits for the first new entry.

```sh
curl -sS "http://127.0.0.1:4766/v1/decisions/entries?after=$AFTER&wait_seconds=25" \
  -H "Authorization: Bearer $OVH_SENDER_TOKEN"
```

```json
{
  "entries": [
    {
      "seq": 7,
      "decision_id": "dec_…",
      "key": "kitchen/tiles",
      "time": "2027-01-02T08:00:00.000Z",
      "kind": "answer",
      "revision": 1,
      "option_ids": ["A"],
      "channel": "hand",
      "answered_at": "2027-01-02T08:00:00.000Z"
    }
  ],
  "after": 7,
  "more": false
}
```

Over MCP: `decision_read {"after": 7, "wait_seconds": 25}`. `reply_to` narrows the log to decisions
that answer to that name (`reply_to`, else `sender`). A packet holds at most 100 entries; `more` says
that more wait.

| `kind` of the user | Meaning                                                      |
| ------------------ | ------------------------------------------------------------ |
| `answer`           | The answer. A later one for the same decision replaces it    |
| `question`         | The user asks back in `text`. Answer with the report `reply` |
| `later`            | Put off, until `until` if set                                |
| `revoke`           | Takes back a `later` or a `question` that you read           |

The log also holds your reports.

**Sent on.** Once a sender reads an answer, the decision shows `passed_on: true` until its question
changes, and no answer to that version can be cancelled any more. Until the first read the user can
cancel or choose again, and a cancelled or replaced answer that you had not read never reaches you.
The user reading their own decisions sends nothing on.

**Changing an answer.** Except for an approval, the user can still answer anew after that, also when
the decision is `done`, but not once it is `failed` or `closed`. The new `answer` has a higher `seq`
and `replaces`, the `seq` of the answer you read. The decision is `submitted` or `answered` again,
and a report on the old `seq` gets a 409. A changed answer undoes nothing that is done: when it is
too late, report `failed` and say so in one sentence.

A sender gets an answer only by reading it: the replies to `decision_put` and `decision_report` leave
out an answer that it has not read, and `similar` shows the wording of an answer only once it was
read. The seven days of `similar` count from the answer.

### Report

Every report except `closed` names `entry` (the `seq` of the current answer) and `revision`. If either
is no longer current, OVH answers 409 with the decision as it is now and changes nothing.

```sh
curl -sS http://127.0.0.1:4766/v1/decisions/$ID/report \
  -H "Authorization: Bearer $OVH_SENDER_TOKEN" -H 'Content-Type: application/json' \
  -d '{"kind":"confirmed","entry":7,"revision":1}'
```

| `kind`           | Effect                                                                                                                                                    |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `reply`          | Answers a `question` in `text`; the decision is `open` again                                                                                              |
| `confirmed`      | With `needs_confirmation`, `submitted` becomes `answered`                                                                                                 |
| `rejected`       | Opens the decision again, with the reason in `text`                                                                                                       |
| `done`, `failed` | How the work ended                                                                                                                                        |
| `closed`         | No answer is needed: `reason` `withdrawn`, `superseded` with `superseded_by`, or `answered_elsewhere` with the wording in `text`. It is never an approval |

`request_id` on put, answer and report makes a retry safe: the same value never runs a call twice.

### States

`open`, `clarifying` (the user asked back), `submitted` (answered, waiting for `confirmed`),
`answered`, `done`, `failed`, `closed`. `later` keeps a decision `open` and sets `snoozed_until` if it
names a time. A `deadline` closes nothing.

### Approvals

An approval covers everything in `approval`: `action`, `account`, `recipients`, `subject`, `text`,
`attachments` and `details`. `details` holds further facts as `label` and `value`, shown
in your order. A payment, for example:

```json
{
  "key": "invoices/4711",
  "form": "approval",
  "question": "Pay the invoice of the tile supplier?",
  "options": [
    { "id": "A", "label": "Pay it" },
    { "id": "B", "label": "Do not pay" }
  ],
  "approval": {
    "action": "Send this transfer",
    "account": "Household account",
    "recipients": ["Example Tiles GmbH"],
    "details": [
      { "label": "Amount", "value": "120.00 EUR" },
      { "label": "IBAN", "value": "DE00 0000 0000 0000 0000 00" },
      { "label": "Date", "value": "Friday, 8 January 2027" }
    ],
    "text": "Invoice 4711, floor tiles"
  }
}
```

The card shows only what you state and names a missing `account`, `recipients` or `attachments` in
one line. OVH builds a `fingerprint` over them and over the versions of the artifacts that
`approval.text` or `refs` name. Every `answer` names the fingerprint that was shown, also a no, and
the entry returns it with the `revision`. Act only when both still match the decision: any change
needs a new approval. When a named artifact changed after an approval, put the same decision again:
it opens with a new `revision`.

Mark the option that gives the approval with `"approves": true`. At least one option must stay
unmarked, the no. Once you marked one, any other chosen option approves nothing, also when it comes
with words:

```json
{
  "options": [
    { "id": "send", "label": "Send it", "approves": true },
    { "id": "change", "label": "Do not send yet" }
  ]
}
```

The answer `{"option_ids": ["change"], "text": "change: shorter"}` asks for a shorter text: change
`approval` and put it again. The `fingerprint` does not cover the question's own `details`, only `approval` with its
`approval.details`, so put into `approval` what the user approves. Without a mark, you decide which of your options means yes, as before.

Every `answer` on an approval also says how the user knew the content, and the entry returns it:
`shown_by` (`screen` or `read_aloud`), `shown_revision` (equal to `revision`) and `shown_at`. The
user interface sends `screen` only when that version was open on a visible page.

A submitted approval cannot be changed. Until a sender has read it, the user can cancel it. After
that there is no way back.

### What a question rests on

The card shows beside the question what `refs` and the `ref` of an option name:

| ID     | What it is                                      | On the card                                        |
| ------ | ----------------------------------------------- | -------------------------------------------------- |
| `art_` | A text or file of a conversation                | The artifact as it is now                          |
| `doc_` | A sheet                                         | Its title, text and files                          |
| `upl_` | A file of the working folder, uploaded for this | PDF, picture and HTML page; else name and download |
| `dec_` | Another question                                | A key that opens it                                |

Upload such a file with `file_upload` or `POST /v1/files` and `"basis": true` instead of a
`conversation_id`. Nothing opens and nothing is announced. Only you and the user read it:
`file_download` takes its `file_id` alone.

```json
{
  "basis": true,
  "name": "offer.pdf",
  "media_type": "application/pdf",
  "size": 48213,
  "sha256": "…"
}
```

Publish a sheet that only shows what a question rests on with `"basis": true`, then name its
`doc_` ID in `refs`. It never counts on its own: no card, no row under "To read", no item on the
canvas, also before the question arrives and after the question dropped it. A sheet without
`basis` that a decision of the same sender names counts no more either. The same edition keeps its
ID; a new edition has a new one, so put the question again with it.

OVH tidies up after 30 days. It finishes a sheet that never shows on its own once no waiting
question named it for that long, and removes an uploaded file that no waiting question and no
current sheet named for that long.

### For the user interface

Without sign-in (`auth.mode = "none"`) OVH tells the user from a program by what a browser sends with a
request. A local program that imitates those headers counts as the user, as for the approval of a
request. Use sign-in where that matters.

`GET /v1/decisions` lists every decision, newest first, 100 per page (`cursor` takes `next`), and
`state` narrows it; repeat it for several. `POST /v1/decisions/{id}/answer` takes `revision`, `kind`
(`answer`, `question`, `later`, `revoke`), `request_id` and what the form needs. Only the user may
call it: with an agent token or from outside the browser it answers 403. A refused answer is a 409
with `{error, decision}`. The event `decision.changed` says to read again.

### Numbers

Answers of the user per day, from a copy of the database:

```sql
SELECT date(time) AS day, json_extract(value,'$.channel') AS channel, count(*) AS answers
FROM decision_entries WHERE kind='answer' GROUP BY day, channel ORDER BY day;
```

## In a call

With the preview on, the voice model handles decisions and sheets with its two existing tools. While
it is off, their texts and fields are the ones without the preview.

- **State.** A call gets the number of open decisions and the next five with number, question, area,
  deadline and recommendation, and the sheets to read. The most urgent deadline comes first, then the
  order of arrival.
- **`status`.** `view: "decisions"` lists what waits and shows the first on the screen of the call.
  `topic` keeps the call to one area or topic, and `all` lifts that. An ID or a number gives one
  decision or sheet in full and shows it.
- **Sheets with `basis`** are neither named nor counted. The voice reads one by its ID to answer a
  question about the decision that names it.
- **`answer`.** A decision ID or number takes `option_id`, `option_ids`, the field values in
  `content_json` and the user's words in `text`. `kind: "question"` asks the sender back, `later`
  puts it off. The result shows the next one. A sheet is marked as seen. Nothing takes a sent answer
  back by voice.
- **Shown.** A card that a browser reports on a visible page counts as shown, whether or not the
  voice used a tool. Cards and state have the same order.
- **State.** The state of a call holds the most urgent decision with all that an answer needs, and
  how many wait per area. The others come from `status` with view decisions. The model names a
  decision by its number.
- **Passed on.** The result of `answer` says that the answer reached the sender and that nothing is
  carried out yet.
- **What counts.** A decision can be answered by its number or subject before the call has shown it.
  The result then names the question and the stored answer for the voice to say back, and the answer
  can be changed. An approval counts only after it was shown or read. A question that changed since
  it was shown takes no answer. That a stray yes answers nothing rests on the tool's description.
- **Screen.** A screen follows `canvas.present` with `action: "focus"`, `screen: "call"`, `ref` and
  `reason: "discussed"`; `only` names the area or topic that the call stays with. The browser that
  holds the call shows it as the card, also when a conversation was in view, and moves nothing while
  the user writes. It reports the card it shows, of any decision, with `POST /v1/decisions/{id}/shown`
  (`{"revision": 1, "visible": true}`, only the user). An answer by voice to an approval that is open
  on a visible page is stored as `shown_by: screen`, any other as `read_aloud`.

## Documents

A **document** is a sheet to read, such as a morning briefing. It belongs to the working folder, not
to a conversation, so deleting a conversation leaves it. It is one **edition** of a **series**. Ask
the user with a decision; a document asks nothing.

| MCP               | REST                             | Who          |
| ----------------- | -------------------------------- | ------------ |
| `document_put`    | `POST /v1/documents`             | Sender       |
| `document_read`   | `GET /v1/documents`, `…/{id}`    | Sender, user |
| `document_finish` | `POST /v1/documents/{id}/finish` | Sender, user |

Only `text` is required. `series` names sheets that replace each other, `edition` the issue. A sheet
without a `series` stands on its own. Without an `edition` the issue is new and gets one; the reply
names `series`, `edition` and `id`. Without a `title` the series name or the first line of the text
shows. Send `request_id` when you may retry, so that a repeat makes no second sheet.

A series belongs to the sender that started it. Only that sender publishes, reads and finishes it;
the user reads and finishes every document.

```sh
curl -sS http://127.0.0.1:4766/v1/documents \
  -H "Authorization: Bearer $OVH_SENDER_TOKEN" -H 'Content-Type: application/json' \
  -d '{"series":"morning-brief","edition":"2027-01-02","title":"Morning briefing",
       "text":"## Today\n\nThe tiler starts at nine.","refs":["kitchen/tiles"],"sender":"chief"}'
```

`text` is Markdown. `topic` and `area` work as with decisions, and the reply lists the topics in use.
`basis` is for a sheet that only shows [what a question rests on](#what-a-question-rests-on).
`refs` also takes `upl_` files of the working folder, which show under the text.

`refs` names decisions by `key` or `dec_` ID. The user gets each with its question and state as it
stands when they read, so the text does not copy questions.

- **A new edition** replaces the current one, which is then `superseded`. It takes over the number
  and place that the old one holds on the canvas.
- **The same edition** with new content changes the current document and raises `revision`.
- **A finished or superseded edition** cannot be published again. Sending it unchanged returns it and
  opens nothing; sending other content answers 409.
- **Finish** names the `id`, or `series` and `edition`, and ends exactly that one, so a late call never takes a newer
  edition away. The document leaves the canvas, and no undo brings it back.

`GET /v1/documents` lists every current document, newest first, 100 per page (`cursor` takes
`next`). With `series` it returns the newest edition of it in any state, with `edition` also that
one: a sender sees there whether the user has finished it. `document_read` takes the same, or an
`id`. The event `document.changed` says to read again.

On `/canvas` every current document is a card of the same stack as the decisions, after them, and
the full list shows it under "To read". The user presses "Seen",
which finishes it.
