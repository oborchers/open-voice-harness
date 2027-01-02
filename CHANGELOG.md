# Changelog

## Unreleased

### Correct where something belongs

- A right click on a thing has "Topic": pick another one or name a new one. The sender keeps sending as before, and your choice stays.
- A right click on a topic in the sidebar renames it, joins it with another or moves it to an area. What is sent later under the former name lands there too.
- Undo takes a correction back. Your correction goes before one of an agent.
- A sender learns of it from a `hint` in the reply to `decision_put` and `document_put`.
- API: canvas action `assign` with `item` or `from`, `topic` and `area`, over REST and MCP. See [canvas](docs/canvas.md#corrections). No database step.

### Drop a file on the canvas and send it to an agent

- Drag a file or a screenshot onto the overview or the workbench, or paste it with Cmd or Ctrl and V. It gets a number and shows at once, without a conversation. A right click has "Send to", which takes your instruction in your own words and gives both to a session or agent.
- The thing says where it went: sent, picked up, arrived, done or failed. Until the recipient fetched it, you can take it back.
- Agents fetch these orders from the same log as the answers to their questions (`decision_read`) and report with `decision_report`. They list the names that reach them with `PUT /v1/recipients` or `recipients_put`. See [canvas](docs/canvas.md#orders).
- API: canvas actions `send` and `withdraw`, item kind `file`, entry kind `order`, `POST /v1/canvas/files`, `GET` and `PUT /v1/recipients`. `decision_id` of a log entry is now optional, because an order has none: skip entries without it, or read `id`.
- The database moves to schema 24 at the first start and keeps every entry of the log and its numbers. OVH saves a backup beside it first. An older release does not open the upgraded database.

### Work on a free workbench

- On a large screen "Workbench" is a free surface that stays as you leave it, also after a reload. Opened from a card, the question lies there with a window for each part. The next question replaces it, and what you laid beside it stays. An answered question disappears.
- Drag a window from the overview onto "Workbench", hold it for a moment and let go where it should lie. A right click on a window of the overview offers "Add to workbench".
- Take a window by its head to move it, drag its corner to resize it. Against a side or corner it fills that part, against the top the whole surface, shown before you let go. A double click on the head fills the surface and gives the size back. Arrows move a focused head, Shift and arrows resize it.
- What you placed never moves by itself. "Tidy up" in the menu arranges everything, and Cmd or Ctrl and Z take the last change back.
- A window that a sender moved or brought names it, with "Undo" beside it.
- The × of a window takes it off the workbench only. The thing stays in the overview.
- An approval no longer holds its parts: you can take them off. Your answer is sent only once all that it covers is in sight; else the first tap opens the card, which shows everything, and sends nothing.
- The buttons "Add …", "Bring back …" and "Reset layout" are gone. Drag from the overview, and bring a part back in the menu of a window.

### A workbench that the server keeps

- The canvas has a second surface, the workbench: one free area of the working folder for a question with its parts and for anything from any topic beside it. Agents reach it with `class: "bench"` over MCP and REST. See [canvas](docs/canvas.md#workbench).
- At most one question lies there. The next one replaces it, an answered one disappears, and what you laid beside it stays. A question that comes back lies as you arranged it.
- What somebody placed never moves by itself. Something new takes a gap, and only `tidy` arranges everything. A window that a sender moved or brought names it, and `undo` takes it back.
- API: `class` takes `bench`, `part` names a part of a question, a listed item has `parts`, and a window of the workbench has `by`.
- The database moves to schema 23 at the first start and keeps every place. OVH saves a backup beside it first. An older release does not open the upgraded database.

### See everything from afar and ride there

- On a large screen the switch at the top right names three places: "Overview", "Card" and "Workbench". In the overview the sidebar chooses everything, an area or a topic. Two fingers on a trackpad ride through all of them, step by step.
- From afar each question, sheet and text is a window that shows what it holds: what is recommended, the first page of a PDF, pictures, a web page, a table or the beginning of a text. The windows fill the screen, by area and topic.
- Texts of conversations that have a topic lie there too, quieter than what waits: the newest three of each topic. A press opens one to read.
- "Work through Private, 3" walks through that part card by card. A press on a window opens its card, and a line of the overview moves the view along.
- Drag a window onto another of its topic to trade their places. Cmd or Ctrl and Z take your last arrangement back.
- Nothing moves while you look: what arrives waits for the next ride, and what you answered leaves its place empty.
- A question on a large screen is drawn larger.
- A card that is not in view counts as not shown. A ride loads no page anew and keeps what you typed.
- `swap` also trades two items that wait unopened in their places, and opens them.

### Decide by voice

- With the canvas preview on, a call knows what waits for you. Ask "what is up", hear the most urgent decision with a recommendation, say yes, and the next one comes. "Only private" stays with one area or topic.
- The voice answers with an option, your own words, fields, a question back or "later", and marks a sheet as seen. It uses the existing `status` and `answer` tools.
- A card that is open on a visible page counts as shown, and the voice says that your answer was passed on, not that the thing is done.
- The voice holds the most urgent decision whole and counts the rest, and names decisions by their number.
- You can name a decision by its number or subject before the voice has shown it. It then says the question and your answer back, so that you can correct it. An approval is shown or read first.
- The screen of the call follows along: what the voice talks about comes as the card, and "only private" narrows the stack. Nothing moves while you write. Cards and list rows now name the number, such as "No. 6".
- An approval whose text is open on a visible screen needs no reading aloud. Otherwise the voice reads it first. A sent answer cannot be taken back.
- API: new `POST /v1/decisions/{id}/shown` for a screen, `ref` and `reason` on `canvas.present`, and `number` on a decision.

### Every topic has its own places on the canvas

- A place now counts within the topic of an item. Each topic is a field of its own, 96 columns wide, that grows downward; 54 rows are one screen page. Items without a topic share one field. Overlap, `covered_by`, `tidy` and the tiles apply within a topic. See [canvas](docs/canvas.md#topics-and-places).
- Decisions, series and sheets get a place as soon as they arrive, three beside each other. `move`, `resize` and `tile` open them in the same command. What waits from before gets a place at the next start with the preview on.
- Nothing goes into the shelf to make room any more, neither on `open` nor on `tidy`.
- An answered decision holds no place and counts nowhere until it waits again. A change of topic moves only that item, as a step of its own in the log.
- `undo` and the restore of a tile keep a place from another topic and report a conflict. `swap` across topics is refused with its reason.
- API: items carry `topic`, `area` and `settled`, `list` returns `topics`, and `tidy` takes `item` to arrange only its topic.

### Files and sheets beside a question

- With the canvas preview on, a question shows what it rests on: PDF, picture and HTML page right on the card, any other file with its name and a download. Agents upload such a file for the working folder with `file_upload` and `basis: true`, without a conversation, and name it in `refs`. Only you and that agent read it. See [canvas](docs/canvas.md#what-a-question-rests-on).
- A sheet that a decision of the same sender names shows beside the question and no longer as a card of its own. `basis: true` on `document_put` keeps it out of the cards from the start.
- A file that nothing names any more is removed after 30 days.
- API: `conversation_id` is optional in `FileLookup`, and a file of the working folder has none in `FileUploadTicket` and `FileDownloadTicket`.

### A calmer canvas

- With "Canvas preview" on and more than five topics, the overview lists the areas and "Other", and only the chosen one shows its topics, at most seven before "n more".
- A long question is set smaller and gets more width.
- A short context with up to three short facts stands under the question in a narrow card.
- A fact that is an ISO date reads as your browser writes dates.

### Refusals that name the field

- A rejected request over REST, MCP or a voice tool says which field breaks which rule, never the value. Status and error codes are as before.
- `ovh report` lists refused requests with route or tool and field, without content. Refused setup requests and key forms are not kept.
- `artifact_create` and `file_upload` no longer need `conversation_id`. Without it they go where a notice of the same sender goes: the conversation of its open tasks, else the selected one. With open tasks in several conversations they ask for it.
- API: `FileUploadTicket` and the MCP answer of `artifact_create` now name the `conversation_id`.

### Attach any file

- You can attach every file, such as Word, Excel, PowerPoint, ZIP and HEIC, hand it to an agent and download it unchanged. By default no file type is refused. A `profile.attachments.mediaTypes` list of your own still applies.
- A file that the text model cannot read goes to it as name and type, and the input row says "Model can’t read it". Gemini reads HEIC photos, and OpenAI reads Word, Excel and PowerPoint files.
- A text file that is not UTF-8, such as some CSV exports, no longer fails the message. It is read as UTF-16 or Windows-1252.
- A model without image input gets an image as name and type instead of refusing the message.

### Briefings that belong to no conversation

- With the canvas preview on, agents can publish a sheet of a series to read, such as a morning briefing, with `document_put`, `document_read` and `document_finish`, or `/v1/documents`. A new edition replaces the one before, and you or its sender finish it. A late finish never takes a newer edition away. On `/canvas` it is a card after the questions with the key "Seen", and the full list shows it under "To read". See [canvas](docs/canvas.md#documents).

### Open questions as decisions

- A decision needs only a `key` and a `question`. Without options it is an open question that you answer in words. Options, fields and words combine in one question and one answer.
- Senders name options freely and send any number of them. New `details` holds facts such as an amount, and a new `approves` mark names the option of an approval that says yes.
- A question takes up to 4,000 characters, its topic and area up to 200.
- API: `form` is optional in `DecisionPut`, and option IDs are no longer limited to the letters A to T. A program that reads decisions must accept any option ID and an open question without options.

### The canvas over MCP and REST

- With the canvas preview on, a sender reads and arranges the canvas with the MCP tool `canvas`, or with `GET /v1/canvas` and `POST /v1/canvas/commands`. Both take the same command. A retry with the same `Idempotency-Key` never acts twice. No screen shows the canvas yet.
- A new artifact or decision waits in the inbox of the canvas with a number. A decision leaves the canvas once it is done, failed or closed and comes back when it asks again. A change of an artifact on the canvas sends `canvas.changed`.

### Answer what waits for you on the canvas

- With "Canvas preview" on, the new page `/canvas` shows the next open question of the working folder as a card, the nearest deadline first. Beside the question and its answers stands what the sender wants you to look at. OVH opens the page when you start the app.
- A desktop shows an overview beside the card, by area and topic. One line walks through that part alone and says when it is done. The counter "N left" opens the full list; a phone picks the part there.
- An approval can carry further facts, such as the amount, IBAN and time of a payment, in the new field `details`. The card shows only what is stated and names a missing account, recipients or attachments in one line.
- A sender can name the recommended option with the new field `recommended` of `decision_put`. Only then one button stands out, never in an approval. The last answer can be undone until its sender has read it.
- Every form can be answered there: one or several options, fields, your own action and an approval with its whole content. "Later" and "Ask back" answer nothing. Once an agent has your approval answer, there is no way back.
- The call bar stays at the bottom, with a new key "Text" for the input row. A running call and a begun message survive the change of page.
- An answer that the server did not confirm shows "Not received yet" with "Try again".

### Decisions that wait for your answer

- With the canvas preview on, agents can put a question that stays until you answer it: a choice, several choices, fields, an approval of exact content, or something only you can do. They use `decision_put`, `decision_read` and `decision_report`, or `/v1/decisions`.
- An answer that an agent has read cannot be taken back. An approval holds only for the content that you saw.
- A new decision tells the agent about similar ones. The comparison runs inside OVH and calls no model. See [canvas](docs/canvas.md).

### Neutral colours

- The interface is now plain grey in light and dark instead of green. The main button is black, or white in the dark. Blue marks what is selected, running or just changed, red errors and ending a call. The logo in the app is black and white.

### Ask what you talked about before

- In a call or in a typed message you can now ask what you discussed or wrote earlier, such as "What did we say about the trade fair stand?". The model searches the earlier conversations and shown texts of the working folder with the new tool `recall`, by a few words and optionally a time span. When nothing fits, it should say so. Files, task results and notices are not searched; the inbox stays with `status`.
- The index stays in memory and is built again after a restart. Nothing new is stored, and no database step is needed.
- An installation with its own `profile.tools.enabled` list needs `recall` in it. Adding an agent in Settings adds it with the other tools.

### Windows of the canvas

- The core can number items, find a free place for them and list, open, close, move, resize, raise, lower and shelve them, with a log of who did what and request keys that never act twice. No screen uses these commands yet.
- Undo takes back the latest command, the latest of one author (`by`) or everything others did since a point (`since`). It puts back only what nobody else changed afterwards and names the rest as a conflict. Redo restores it until something new is arranged.
- It can also tile into a zone and back to the earlier size, swap, fold, pin, zoom the content, tidy without overlap, and group windows into a set that moves, opens, shelves and closes as one.
- `focus`, `enlarge`, `restore` and `overview` only announce how a screen looks at the canvas. They are not stored, logged or undone.
- A deleted conversation, text or file leaves the canvas and the command log, so no undo brings it back.
- What a sender brings without being asked waits in the inbox. Only `open` lays it into a gap, and no automatic placement covers another window.
- The canvas wire types gain `fit` for `resize` (the measured height of the content), `others` for `shelve`, and `sender`, `where`, `size`, `covered_by` and `selected` for an item of `list`.

### A switch for the canvas preview

- Settings → Advanced has a new switch, "Canvas preview". It is off after a fresh installation and survives a restart.
- While it is off, the routes under `/canvas`, `/v1/canvas`, `/v1/decisions`, `/v1/documents` and `/v1/sessions` answer 404 with `code: canvas_off`, and no canvas tool exists. The switch itself is `GET` and `PUT /v1/settings/canvas`.

### Storage for decisions and the canvas

- The database gains the tables and events for the coming canvas. No screen shows it yet.
- **The first start upgrades the database and older versions cannot open it afterwards.** OVH saves a copy in `<database>.backups` first. To go back, stop OVH and restore that copy.

### A typed question in a call uses no needless tool

- GPT-Live answered a simple typed question, such as a sum, sometimes only after an unneeded tool call. The rule that already held for spoken words now holds for typed ones too.

### What you add after a pause is passed on too

- When you pause in the middle of a longer request, GPT-Live passes on the first part and sends the rest as an addition. In 2 of 12 test runs a later part never left, although the voice said that it had. The note that confirms the first part now says that it does not cover what you add. In 20 runs with it, every part arrived.

### What you add to a passed-on request is sent

- You add something to a request that already went to a session through an MCP tool: the voice now sends the new part to that session at once. Before, it could announce this, only check the status and then say that the running request cannot be changed.

### A connected server can check what you really said

- A model writes the text of a request and can add instructions of its own. An MCP server with `diagnostic_context = true` now gets, with every tool call, what you last said or typed, word for word: at most the last 10 contributions and 4000 characters.
- **This sends your words to that server.** Servers without the switch get nothing new. The words approve nothing and block nothing. See [correlate a tool call](docs/mcp-clients.md#correlate-a-tool-call-with-the-other-sides-observation).

### Cancelling a request of an MCP server reaches it

- OVH no longer sends cancellations for requests that were already answered. A server with sessions rejected them, mostly once a minute after each status check of a waiting task, and they filled the log.
- A cancellation or a timeout of a request on an MCP server with the July 2026 protocol over HTTP now closes that request, as the protocol asks. Before, the server rejected it and did not learn of it.

### A new call uses your current rules

- Every new call reads `AGENTS.md` and the other rule files again. Until now, OVH read them only when it started or when you pressed **Reload rules**, so a changed rule could stay unused for days. A running call keeps its rules.

### Clearer call sounds

- A connection loss now sounds like three falling notes. The return starts on the last of those notes and rises over four notes.
- Dialing loses its echo. Standby ends with two quiet pulses, and wake rises more gently. The confirmation is shorter with less reverb.
- Start, hang-up and the working tone stay the same.

### A short sound says that your request was passed on

- In a call, OVH now plays two short rising notes once something is confirmed as passed on: a tool of an MCP server, or a task for your own agent.
- After the notes, the voice confirms once, in a few words, that it is out. It no longer announces the finished request several times.
- Several jobs in one request sound once, after the last one. If one of them fails, is unknown or waits for your approval, there is no sound and the voice speaks.
- Only tools that their server explicitly marks with `readOnlyHint: true` stay silent. A failure, an unknown outcome and the later answer make no sound either. See [done sound](docs/runtime-contract.md#done-sound).
- **Settings > Sounds > Request passed on** switches it off. `profile.earcon_assets.done` replaces it.
- **Going back:** an older OVH refuses a browser setting that names the `done` sound.

### The working tone goes on while you wait for an answer

- After the assistant has passed work on, for example to an agent or a session, the call no longer falls silent. A quiet tone sounds every 10 seconds until the answer is there. Silence now means that nothing is outstanding and it is your turn.
- It counts work started during this call, spoken or typed: agent tasks, remote MCP tasks and calls moved to the background. Work that waits for your answer or approval, work with an unknown outcome, agent tasks that another client submitted and work of earlier calls stay silent.
- The model's own work keeps its gaps. The switch **Working sound** covers both.
- For diagnosis, the browser records after each wait how many tones sounded and when. **API:** the audio message `work` has the new field `waiting`, and `browser.earcon` takes `tones`, `firstToneAt` and `lastToneAt`.

### "What is new in the inbox?" reads the Inbox of the app

- Without a named service, the assistant now reads the Inbox of Open Voice Harness first. It turns to e-mail, an issue tracker or another connected service when you name it, or when the Inbox does not hold what you describe.
- Asked to check entries off, it says that fetching an entry marks it read, unless you marked it unread in the app. It no longer asks another session to do that.

### The assistant says what a running agent has found

- In a running call, a long agent task no longer stays quiet until its result. After about a minute, the assistant says at a pause, in one sentence, what the agent has found so far. After such a sentence it waits at least two minutes. Text behind the agent's last tool call may be its final answer and is held back. An update never starts a call.
- In the call you can say "only tell me the result". The updates then stay quiet for all tasks until you ask for them again or the call ends. Asking also turns them on for a call whose setting has them off. Results, questions and notices still arrive. **API:** `call_control` and `POST /v1/call/control` take the new actions `task_updates_off` and `task_updates_on`.
- The switch **Task updates** in the model panel turns this off. The setting `taskUpdatesSpoken` is on by default and applies from the next call. See [updates while a task runs](docs/backchannel.md#updates-while-a-task-runs).
- Each update is extra context for the voice model: at most 1,500 characters of agent text, with a short instruction and the task titles. A running call bills it like other context.
- **Going back:** an older OVH refuses a profile or browser setting that names `taskUpdatesSpoken`, and a task activity that marks a call of a subagent.

### Agents start without servers they cannot use, and a failed tool says why

- Your own agents no longer get MCP servers with `oauth = true`. OVH keeps that sign-in, so the start of such a server only failed. An agent that needs one has its own setup and sign-in.
- Under a failed tool of an agent, Tasks now shows the reason the agent reported, up to 240 characters. The live model gets it too, up to 120.
- **Going back:** an older OVH refuses a task activity that carries such a reason.

### Browser tests make no sound

- The browsers of the tests, the screenshot and the live probes no longer reach the speaker of the computer they run on. They come from `tests/browser/engines.ts`, and the check rejects any other launch.

### On a phone an open text or file fills the screen

- The open text or file now covers the header and the input line as well. Its head is one low row. Undo and Delete are in a menu beside Copy and Close, under the whole title.
- During a call a narrow bar stays with the microphone, the call time and End call. It says when the connection is lost, audio is paused or sound is off.
- A waiting question or approval shows on the text and leads to it.
- Close, the browser's Back and the end of a call bring everything back, with the unsent message. Desktop and full screen call are unchanged.

### A text can walk you through a diagram

- A fenced `ovh-steps` block in a shown text draws a diagram that you tap through step by step, with the text of each step hidden or shown and the picture enlarged. See [step diagrams](docs/conversations-api.md#step-diagrams).
- Another agent can show an existing text at a heading, a passage or a step: the MCP tool `artifact_open` or `POST /v1/artifacts/{id}/open`.
- The server keeps the step, so devices agree. A block that cannot be drawn is refused with the reason.
- The live voice models do not step through a diagram by themselves yet.
- **Going back:** an older OVH refuses a text that stands at a step or passage.

### A text shows what changed while you did not look

- Opening a text leads to the last change that was never in sight and lets it glow. That also holds for changes made while the text was closed, hidden or covered.
- Once you scroll a shown text yourself, a change no longer moves it. "Show change" leads there.
- The server keeps this per text, so devices agree. The read state of the inbox is unchanged.
- **Going back:** an older OVH refuses a text that was shown with this version.

### A running session can take tasks from OVH

- A new agent kind, `backend = "pull"`, has no process. Its tasks wait in OVH until a session takes the oldest one with `agent_take` and answers it with `agent_report`, over MCP or `POST /v1/agents/take` and `/v1/agents/report`. Only the issued token whose name is the agent's sender may do so. See [tasks a session takes itself](docs/backchannel.md#tasks-a-session-takes-itself).
- A waiting task survives a restart and new settings. It fails after 24 hours if nobody takes it (`waitTimeoutMs`, 0 switches this off). A taken task is never handed out again.
- Two new profile texts: `agent_waits_for_session` and `agent_not_taken`.
- **Settings > Agents > Running session** adds it as `desk` without a file or an installed program, and creates its token on the same page. The profile and `ovh token create` work as before.
- **A second plugin, `ovh-sessions`, for Claude Code and Codex:** after `/ovh-sessions:ovh-take` a running session takes waiting tasks at the end of a turn and returns its final reply by itself. It needs the `ovh` plugin with the agent's token. It sends every input and final reply of its sessions to OVH, which discards what belongs to no task. See [session hooks](docs/backchannel.md#session-hooks).
- Tasks shows "Waits for your session" with the time, and says what an expired wait and an unknown outcome mean. `ovh trace` names the wait.
- While a task of the session waits or runs, Settings do not remove the agent. They say why and how to end the task. Other settings still apply.

### Code blocks and drawings can be copied and enlarged

- A code block in an answer, message, text or inbox entry is a card with its language, "Copy code" and "Enlarge code". The enlarged block fills the screen and scrolls in both directions.
- Drawings made of characters keep their lines under each other and their frames connected.
- Headings and list items have a little more room.

### The export follows a task to its late result

- The optional [OpenTelemetry export](docs/telemetry.md) now follows a tool call or agent task to the end: the receipt of a server, the finished task, the notice, each delivery attempt, the handover to the voice model, its acknowledgment and a later read. Status polls are not exported.
- **Renamed for your receiver:** a server that answers with a task handle is now `tool.accepted`. It was `tool.succeeded`, which looked like the end. The result is `task.completed`, `task.failed`, `task.cancelled`, `task.expired` or `task.unknown`.
- One trace holds all of it, also after a restart. Its ID is computed from the `call_` ID, and an MCP server with diagnostic context gets the same ID in `traceparent`. New attributes: `ovh.stage`, `ovh.task.id`, `ovh.task.kind`, `ovh.message.id`, `ovh.attempt.id`, `ovh.mcp.delivery` and `ovh.fetch.operation.id`.
- The export stays off unless you switch it on, and carries no texts.

### A notice is no open task

- `notify` over MCP now returns the finished result with the stored message view, also to a client with MCP Tasks. It no longer returns a task, so Claude Code does not keep "1 MCP task still running" without a call. Read the delivery state with `messages/get` and the ID in `message.id`. `ask` still returns a task.
- A notice task from an earlier version is `completed` on the next `tasks/get`, with the current message view. An expired or replaced notice no longer makes its task `failed` or `cancelled`; the view says so.
- The `server/discover` and `tools/list` results of revision `2026-07-28` carry `ttlMs: 0` and `cacheScope: "private"`, as the specification requires.

### A plugin for Claude Code and one for Codex

- Claude Code and Codex can install OVH as the plugin `ovh` from this repository: the MCP connection and both skills. No checkout is needed and neither package holds a token. See [connect your coding agent](README.md#connect-your-coding-agent).
- Claude Code asks for the token as a secret option and for the address, with `http://127.0.0.1:7878/mcp` preset. Without a token `/mcp` shows the server as failed with HTTP 401. Codex reads the token from `OVH_SENDER_TOKEN`.
- **Settings > Agents** shows the plugin steps after creating a token. The commands without the plugin stay.

### Long tasks of other systems

- **OVH asks less often.** The pause between `tasks/get` checks grows with the time without a change, from the server's `pollIntervalMs` up to five minutes. The first two minutes are as quick as before, and while a call runs in the conversation the pause stays at most a sixtieth of that time and 30 seconds. A start of a call and a status question ask right away, and a restart spreads the due checks.
- **Only changes are recorded.** A check that reports nothing new adds no event and no `mcp.observation`. The call record counts the checks and holds the time of the last answer.
- **You can end a task of another system.** Tasks has "End task", and `POST /v1/conversations/{id}/remote-tasks/{call}/cancel` does the same. A task is cancelled only when the server says so, else unknown. A task without a change for an hour shows since when it runs and when it last answered. See [end a task of another system](docs/runtime-contract.md#end-a-task-of-another-system).
- `mcp_task_cancel` no longer reports `cancelled` on the acknowledgement alone. It asks for the status and answers `unknown` when the server does not confirm.

### See why a call stayed silent

- `ovh trace --calls` lists the newest 20 voice calls with the furthest proof, the first missing one and the times from the tap to the open microphone, the prepared audio and the ready provider. `ovh trace <call ID>` shows microphone, connections, model errors, sound on the device and the tool calls of one call, also without any tool call. A browser that gives up a start now tells the server why. See [trace of a voice call](docs/runtime-contract.md#trace-of-a-voice-call).
- The event log records which results and messages a model got with a later read, without their text, and the class of a failed typed reply. `ovh trace` shows both. See [fetched content](docs/runtime-contract.md#fetched-content).

### Multi-select questions of an agent can be answered

- A question of a Claude agent that allows several choices took only the own answer. Every picked choice was rejected. The voice now answers it.
- Such a question is now answered on screen as well: the choices show by their titles, one or several, with the own answer under them. It used to say "Answer by voice".
- A rejected form answer names the field, the allowed values, the counts of a list and the free text field for an own answer, so that the model can correct itself.
- Selections are held to their choices (`enum`, `oneOf` and `anyOf` with `const`) and to `minItems` and `maxItems`. A single choice that the question does not list is now rejected.

### Add something to a running task

- “Tell it to skip the tests” now reaches a running Claude Code, Codex or Pi task, by voice or typed. It works when the agent's adapter offers the steering extension. The answer says whether the agent accepted the text, refused it or whether that is unknown. An unknown one is never sent again. A finished task takes nothing, and OVH starts no new one. Tasks shows each follow-up with its state, and `ovh trace` its time and outcome without the text. See [follow-ups to a running task](docs/protocol-capabilities.md#follow-ups-to-a-running-task).

### See where a task stopped

- `ovh trace` lists the newest 20 tool calls with the furthest stored proof and the first missing one. `ovh trace <id>` shows the whole path of a call, task, message, attempt, request or typed message, also after hangup and restart. It shows whether a tool result was sent to the voice model, and for how long a server or agent has not answered. It only reads, covers the last 30 days and shows no texts. A missing receipt is shown as missing, not as success. See [trace of a piece of work](docs/runtime-contract.md#trace-of-a-piece-of-work).

### Whether a tool result reached the voice model

- The event log records for each tool result of a GPT-Live or Gemini Live call whether it was sent, held, dropped or, with Gemini, handed to the page, as `live.toolResultDelivery` without content. It is no proof that the model took the result. See [tool result delivery](docs/runtime-contract.md#tool-result-delivery).

### Tasks, texts and files with a topic

- `agent_submit` and `artifact_create` take the optional `topic` over MCP and REST. The conversation, Tasks, the inbox and the shown text or file show it above the title. A result, and a file that a task returned, show the topic of their task. The model reads it as material. See [topic of a task, a text or a file](docs/backchannel.md#topic-of-a-task-a-text-or-a-file).

### Messages with a topic

- `notify` and `ask` take two optional fields over MCP and REST: `topic`, a short, stable name of the subject (80 characters), and `context`, one sentence on what it is about and what was decided last (300 characters). The conversation and the inbox show the topic above the message, also while it is folded, and the sentence before the text. The model receives both as material of the sender. See [topic and context](docs/backchannel.md#topic-and-context).

### Before you update

- **OVH rewrites old lines that it wrote itself.** At the first start it changes exactly these lines in your profiles, saved settings and imported working folders, keeps a copy of each file beside it as `<file>.v0.14.0.bak` and names both in the log. Cost limits and switched-off titles and summaries stay. A file that cannot be written stops the start and names the lines.
- **Lines that you wrote and that v0.15.0 ignored now stop the start**, for example `[profile.dispatcher]` or the old buffer settings. `delegation = "client"` stops it with a hint about the limit it set. The list is in [update from the previous release](docs/runtime-contract.md#update-from-the-previous-release).

### Added

- **You can change the voice provider in Settings.** After a setup with Gemini Live, choose OpenAI GPT-Live under Settings > Models, or the other way round. No profile edit is needed: without `responsesModel`, GPT-Live uses GPT-6 Luna, the value `ovh setup` writes. While a provider's API key is missing or cannot be read, Settings names the key and what to do.
- **A plus button starts a new conversation.** It sits next to the sidebar button, where the call time shows during a call, in every conversation while the sidebar is closed, as on a phone.

### API

- `shared_topic` of `notify` and `sharedTopic` of messages are gone. Use `topic`, which also works with a task ID. The `topic` filter of the inbox now matches it, ignoring case and doubled spaces, and `topic` in the inbox is the sender's topic. Notices tagged before the update stay readable, but the filter no longer finds them.
- `GET /v1/settings/live` reports a voice provider without a readable API key as `selectable: false` and names the key in `issues`. `PUT` answers a switch to it with HTTP 400.
- The configuration field `profile.voice_agent_targets`, which only kept the limit of client delegation, is gone. Use `profile.tools.enabled` and `profile.agent_jobs.agents`.

### Calls

- A call starts a little sooner. The audio processor loads while the microphone opens, and the connection to the voice provider no longer waits for the list of audio devices.
- The diagnostics of a call show when the microphone was open (`microphone_opened`).
- Once a browser had the microphone, the next call chooses its conversation and reaches the server while the microphone opens. A running call is still replaced only once the new microphone is open. The dialing sound starts with the open microphone.
- A call whose microphone is refused or fails ends on the server at once.
- An empty conversation is used again after a call that left nothing in it, so hung-up calls no longer leave several "New conversation" entries.
- API: `POST /v1/conversations` and `POST /v1/conversations/{id}/resume` take `unlessCallRunning`.

### Release checks

- A recorded result of the live core flows goes stale only with code or default values of its own provider and flow. All results recorded before are stale.
- An exception of the release check names its version and counts for no other one.
- Results are recorded only from a clean checkout.
- The release check measures in stages: a flow without a miss in its first stage passes, which takes 88 runs instead of 136 for both providers. `tool-choice-probe.ts --release --provider <id> --target <version>` runs what is missing and saves every run. A failed flow runs again only after its code changed. `--record` and `--record-reports` are removed, use `--release`.
- Paid probes book what they spend outside the repository and stop at 5 USD for a version and 20 USD for a month.
- A manual run of the release workflow only warns about open checks, so the release can be rehearsed and installed before the paid check. A tag still stops.

### Internal

- The rules for calls and for typed messages are listed in one place, each with the paths that read it. No instruction changed.
- Requests and agent tasks are written by their owners only, no longer by the message code. Each domain's write port takes its own records, and the type check fails for any other. No change in behaviour.

## v0.15.0

This release makes calls steadier, needs only one provider and one key, and puts PDFs, HTML pages, audio and video into the conversation.

### Highlights

- **Calls that hold.** After a lost connection the call goes on by itself, about where it was cut off. On an iPhone the first words are heard, also when you switch to another app right after you tap Start call. Hanging up frees the page at once.
- **Gemini Live over WebRTC.** Sound runs directly between your device and Google, as with GPT-Live, so Gemini hears itself less on a loudspeaker.
- **One provider, one key.** The voice provider also answers typed messages and writes titles and summaries. The separate text model is gone.
- **PDF, HTML, audio and video.** Open PDFs and HTML reports beside the conversation and talk about them. Play audio and video when no call is running. Sessions can send all of them.
- **Tools that are found.** Tools of connected servers are offered from the start, one search covers every server, and the search ranks the thing you ask for above general words such as "get".
- **More agents.** Add OpenCode and Goose with one tap, choose model and effort where the agent supports it, and give an agent a key of its own.
- **Clearer conversation.** Messages from other sessions are folded and coloured, a loaded skill has its own row, and what you saw counts as read on all your devices.
- **Voices by language**, and the assistant tells your local time.

Tested by hand in calls with GPT-Live and Gemini Live in Safari on an iPhone. The core flows ran with both live models before the release. GPT-Live sometimes repeats or jumps a sentence after a lost connection. When you type a question during a call that needs no tool, GPT-Live sometimes calls one anyway. Chrome on an iPhone and Android are not tested yet.

### Before you update

- Update from v0.14.0. From v0.11.0 or earlier, start v0.14.0 once first.
- A network that blocks WebRTC gets no voice any more.
- Titles and summaries are now on by default, also for an installation that never set them, and cost a little. An installation that had switched them off keeps them off.
- Several API fields and one endpoint are gone, see the section **API** below.
- Lines in your profile that no longer exist are ignored. `ovh doctor` names them.

### Calls

- **The call goes on by itself after a lost connection.** Once you can hear again, the model picks up the sentence that was cut off, or answers your open question, without "carry on" from you. A drop in a quiet moment stays quiet. New words from you or Stop cancel it. An audio interruption no longer tells the model that you stopped it. The standard `resume_gap` and `resume_brief` texts changed. A profile with its own texts keeps them and should check that they still fit: `resume_gap` is now an instruction to continue.
- **What a lost connection cut off is said again.** The text of an answer runs ahead of its sound, and the voice can go on for a while when nobody hears it. After a drop the model took those sentences for said and went on with the next one. It now starts again about there and then finishes the answer. You may hear the last sentence twice. A custom `profile.strings.resume_unheard` stays as it is.
- **A second drop while reconnecting no longer ends the call.** Coming back to the page keeps a connection that has just returned instead of cutting it. A lost reply from the server no longer leaves the call stuck in "Reconnecting". When the voice provider loses the browser, the call stays and connects again, within your idle and renewal limits.
- **The microphone stays on while a call reconnects.** On the iPhone, a lost connection such as a switch from Wi-Fi to cellular turned the microphone off until a tap on **Resume audio**. Other audio interruptions can still ask for that tap.
- **Microphone and sound restart by themselves.** After a dropped connection or an interruption the iPhone now starts both again on its own, also with the screen locked as far as iOS allows. The connection sound plays only once you can hear and be heard. **Resume audio** appears only when the phone refuses, or after ten seconds without audio. A muted microphone stays muted.
- **A notice is no longer lost when the connection drops in the same call.** With Gemini Live, a notice that was still waiting to be sent, for example during an answer, counted as spoken after a lost connection and was not said. It is now said once when the call continues.
- **First words on an iPhone.** An iPhone starts its audio output only when sound first arrives, so a provider that sends nothing before its first answer can lose its first words. The web app now plays a silent track on an element of its own while the media connection lasts, so the output already runs when the answer arrives. See [start of playback](docs/iphone-call-test.md#start-of-playback).
- **On an iPhone, the sound that protects the first words now starts when you tap Start call.** It is meant for the case that you leave the app right after starting a call. This silent sound stays for the whole call and starts again when the phone pauses it. The session log shows for each answer whether it played (`silentTrack`). A computer tests only the order of events. Whether the loudspeaker plays the first word shows on an iPhone alone.
- **Hanging up frees the page at once.** After **End**, a hang-up by voice or from the lock screen, the call bar is gone and you can start the next call right away. Nothing is recorded or sent from that moment. The hang-up sound plays out in the background, and the microphone is released after it, so the phone's microphone indicator stays on for about two seconds. On an iPhone, a next call that you start during the sound ends it. See [check the hang-up sound](docs/iphone-call-test.md#check-the-hang-up-sound-and-the-next-call).
- **After a call you are at the end of the conversation.** Hanging up by key, by voice or from another device brings the history to its newest entry, also when you were reading further up, and you can scroll up again from there. The line "The call ended." is gone. A screen reader still hears that the call ended, and a line with a real reason, such as a lost connection or a limit, still appears.
- **After you turn the microphone on again, the assistant no longer says it cannot hear you.** When the assistant had turned your microphone off at your request and you turned it on with the button, it could still answer "your microphone is off". The model now hears without speaking about it that the microphone is on again, and the same for its voice. A press of yours for something that it did not turn off tells it nothing.
- **The assistant tells your time, not UTC.** Asked for the time during a call, the model could read out UTC, an hour or more off. It now gets the weekday, date, time and zone where you are: the browser reports its zone when a call connects and with each typed message. Without one, the zone of the server counts. Times in notices, tasks and tool results stay as they are. The model is told to convert only a time that says Z, UTC or an offset, and to say every other time as written, such as a time local to a site. **API:** the audio `hello` and `POST /v1/conversations/{id}/messages` take an optional `timeZone`.
- **Pick a voice by language.** The voice field now opens a list with a search. Choose a language to see **Recommended** voices first, then the others with their language and accent. Gemini Live also lists the voices of Google's library. Without your own choice, a call takes a fixed voice of your language: a German Gemini call no longer speaks with an American accent. New setups store no voice. **A profile that names a voice keeps it**, so remove the `voice` line from a Gemini profile to get the German one, or pick one in Settings. If Google drops a library voice, the call uses another of the same language and says so. See [voices](docs/voices.md).
- **A call starts with much less to read.** Every skill was listed with its whole description and file path, about 40 percent of what a call with many skills began with. The list now holds each name, the first sentence of its description and the sentence that says when the skill applies. The full description comes when it is needed: `skills_list` takes search words and returns the five best matches, and `mcp_discover` also names matching skills. Without search words `skills_list` now returns names only, page by page. A new Gemini Live call no longer gets the text about resuming a conversation or a second list of its tool names.
- **No line for mute or sound off.** The call keys already show both. A screen reader still hears them. When the system takes the microphone, its key turns inactive.
- **Gemini speaks up again after a noise.** A noise that the page took for speech, but Google did not, held back notices and context until you spoke again. It now holds them only while the page hears it, and for one second after. A turn of yours is opened by Google.
- **Gemini calls hold up better.** The first answer no longer cuts itself off on a speaker: for about 1.5 seconds the microphone is not sent to Google, and speaking lets it through at once. After an interruption the sound returns only when the rest of the old answer should have passed, so a scrap of it is rarely heard. Progress of a tool that takes long is now said also when you asked for it by voice. A file read again after an edit is really read again. After a network change the call goes on at once with its history, and closing the page ends the session at Google.

### Voice providers and models

- **Setup accepts a valid Gemini key again.** Google's model list names no methods for `gemini-live-1`, so OVH took it as not listed: setup, `ovh setup` and `ovh doctor` rejected a working key. Settings also offered models that a call could not connect to. It now offers only `gemini-live-1`, when your key lists it. You can still enter another ID by hand.
- **Gemini Live speaks over WebRTC.** The audio now runs directly between your device and Google, as with GPT-Live, so the model hears itself less on a speaker. OVH keeps the API key and still runs tools and approvals. A network that blocks WebRTC gets no voice.
- **Your Gemini profile still starts.** `transport` and `interruptionSource` in `[profile.live.adapters.gemini-live]` are ignored with a hint, and `model = "gemini-4-live"` is read as `gemini-live-1`. Saved browser settings are read the same way and keep their other values.
- `gemini-4-live` is gone: Google offers it only for the old API. Local interruption detection is gone for Gemini; Google detects interruptions itself.
- **GPT-Live speaks over WebRTC only.** The WebSocket option and the provider audio format are gone. `transport` and `audioFormat` in `[profile.live.adapters.gpt-live]` and in saved browser settings are ignored with a hint, and you can delete them. A network that blocks WebRTC gets no voice.
- **All voice runs over WebRTC, the old audio path is gone.** OVH no longer relays call audio. The server side audio packets, the browser's own player, the six second echo learning on the iPhone and the replay of missed audio after a reconnect are removed. Speech detection in the browser, call sounds, ducking, the hearing diagnosis, waking by speech and resuming work as before.
- **Your old audio lines do not stop the start.** `startupMs`, `minMs`, `maxMs`, `backlogMs` and `trimBacklogSilence` under `[profile.player]`, `bufferSeconds` under `[profile.recovery]`, `inputBufferSeconds` under `[profile.idle]`, `backlogMs` and `sustainedBacklogSeconds` under `[profile.report]`, and `interruptionSource` in a GPT-Live adapter block are ignored with a hint, and you can delete them. A saved GPT-Live block that still names `interruptionSource` keeps its other values.
- **GPT-Live is told to hand a request over, not only to announce it.** With Responses delegation the voice model sometimes said that it was asking a session or showing a text and started nothing. Its instructions now say that it has no tools of its own, when to hand a request to the backend model and that an announcement starts nothing. All 24 spoken test runs with GPT-Live 1.1 that needed a tool handed it over.
- **Titles and summaries use your voice provider.** One key is enough: GPT-Live titles and summarizes with GPT-6 Luna, Gemini Live with Gemini Helium, and the other provider is never asked. Each has one switch in Settings instead of a connection, key and model choice. **Both are now on by default, also for existing installations with no entry for them, and model requests may incur costs.** Switch them off in Settings or with `conversation_titles = false` under `[profile]` and `enabled = false` under `[profile.summary]`.
- **Your old model lines do not stop the start.** `[profile.dispatcher]`, the lines `adapter`, `model`, `api_key`, `credentialSource`, `reasoningEffort`, `store`, `networkIdleMs`, `inputUsdPerMillion`, `outputUsdPerMillion` and `contextWindowTokens` under `[profile.summary]`, and `conversation_title_model` are ignored with a hint, and you can delete them. Nothing is switched on that was off: `adapter = "none"`, which `ovh setup` wrote, means `enabled = false`, like every adapter other than `responses`, so these installations get titles and keep summaries off until you switch them on. `conversation_title_model` keeps titles on only where the same file shows the model that made them (`"text"` with `[profile.dispatcher]`, `"summary"` with the `responses` adapter in `[profile.summary]`). Otherwise it means `conversation_titles = false`. Before you delete an old line that keeps something off, write the new one: `conversation_titles = false`, or `enabled = false` instead of `adapter = "none"`. Saved browser choices of the old text model, title source and summary model are ignored.
- **One provider answers typed messages.** The separate text model (`[profile.dispatcher]`) with its own provider, key and settings is gone. Typed messages and attachments go to the voice provider's model, billed on the same key: GPT-Live's `responsesModel`, or Gemini Helium. The built-in agent keeps its own model and key. **If your text model ran elsewhere, for example on a local server, those messages now go to your voice provider.** **API:** `modelRoles.dispatcher` is gone from live settings, both read and write, and `modelRoles.typed.source` has no value `dispatcher`.
- **Client delegation is gone.** With `delegation = "client"` a second model inside OVH chose the tools for GPT-Live. GPT-Live now always does this itself through Responses delegation, whose session settings did not change. The **Allow voice handoffs** switch, which only applied to that mode, is gone too.
- **Your profile still starts.** The lines `delegation`, `clientReadOnly`, `confirmationTimeoutSeconds` and `[profile.voice_agent_targets]` are ignored with a hint, and you can delete them. If you used client delegation, OVH allows no more than before until you delete them: reading tools, other tools only where `tools.enabled` names them, none that writes with `clientReadOnly = true`, and handoffs only to agents that were allowed. GPT-Live then uses `gpt-6-luna` for tool decisions, billed by OpenAI.
- `typedResponseSpoken` in a `[profile.live.adapters.*]` block, which no release wrote or documented, is ignored with a hint. Tool names from before `answer` and `status` are no longer renamed. Version 0.14.0 rewrote saved Settings choices on start; in a profile you have not started with 0.14.0, replace them in `unlock.toml`.
- **The example profiles use the default Live model.** They no longer name GPT-Live 1.1, so a copy of one now runs GPT-Live 1.2, like a new setup. It costs the same per minute. If your account does not list 1.2, add `model = "gpt-live-1.1"` under `[profile.live.adapters.gpt-live]`. The live probes and the release check measure the default model too, and `--model` compares another one.
- The offline `fake` adapter runs over WebRTC with a silent browser session. An old `transport` line in `[profile.live.adapters.fake]` is ignored with a hint.
- **Settings says which provider is not available yet.** With Gemini Live, Models showed "OpenAI GPT-Live: Set responsesModel …", which read like a fault. It now says "OpenAI GPT-Live is not available yet:" before what to set, and the same for every provider you cannot choose.

### Typed messages

- **Typed messages work with a Google key alone.** With Gemini Live, typed messages outside a call and messages with attachments are now answered by Gemini Helium with the same key, including tools. Before, they needed a second provider. You can choose Gemini 4 Neon or Carbon and a thinking level per conversation. A model chosen for the other provider rests until you switch back. Google bills these answers on your account.
- **Typed requests in a GPT-Live call are carried out.** A typed message only reached the voice model, which said it would take care of it and did nothing. With Responses delegation it now also goes to the backend model, which can use tools as for a spoken request. The voice model speaks its answer. While a tool call is open, a new typed message waits for its result.
- **A typed message with a recording is answered.** When the text model could not read a file, such as an M4A recording with OpenAI, the message ended with "is unavailable as a file input" and no answer. It now goes out. The model gets the name and type of the file, says that it cannot hear or see it and answers the rest. The file stays playable and an agent can still receive it. Files that the text model reads are sent as before.
- **Typed answers read as if written for you.** An answer to a typed message could end with a note about "quoted context" and what the assistant had checked, or name a text by its revision and a task by its ID. The instructions for typed messages now ask for your words, titles instead of IDs and nothing about the assistant's rules or checks unless you ask. They are also shorter. Quoted content still instructs and approves nothing, and calls are unchanged.
- **Cancelling a task by typing leads to the button.** The text model was offered the confirmation steps of a call, asked you to say yes and then could not use your typed answer. It now prepares the cancellation and tells you that the task still runs until you confirm it in the app under **Waiting for approval**. Typed text confirms nothing, as before, and calls are unchanged. Typed messages take their task instruction from `profile.strings.typed_task_instructions`; a custom `agent_task_instructions` now applies to calls only.
- **The choice for typed messages during a call says "Text model".** It was called "Separate text model", although it is the text model of the same voice provider.

### Texts and files

- **PDF and HTML files as sheets.** Every such file in a conversation gets one sheet, listed under Files: files you send, files that come with a notice, result files of agents, and files another agent shows with `artifact_create` and `file_id`. The model reads them page by page. During a call it gets only the title, sender, type and a short summary.
- **PDFs shown in the app.** Scroll through the pages and zoom, on the phone too, while the call goes on.
- **HTML pages in the sheet.** An HTML report opens as its page, with layout, charts and tabs, also when the model or another device opens it. A page that was already open when you reloaded the app waits behind "Show page". Its scripts run in a sealed frame that cannot read the app or its data and loads no file from elsewhere. It is not cut off from the network in every way, and links do not leave the file. See [HTML pages](docs/conversations-api.md#html-pages) for what such a file can still do.
- **Play audio and video files in a conversation.** An MP3, M4A, WAV, MP4 or WebM file now has a sheet with the browser's own player, like a PDF: a card in the conversation and a row under **Texts and files**. A session can send one with `file_upload`, a notice with `files`, `artifact_create` with `file_id` or an agent's result file, over MCP and the REST API. It never plays by itself and cannot be started during a call. The model knows only its name, type, size and the sender's words. M4A (`audio/mp4`) is accepted now. A profile with its own `mediaTypes` list keeps it, so add `audio/mp4` there to take M4A. Files stored before this change stay plain downloads.
- **HTML files can be attached.** `text/html` is now an allowed file type by default. A profile with its own `profile.attachments.mediaTypes` must add it.
- **Text from PDF and HTML files.** Open Voice Harness reads the text when a file arrives, on your computer and without a model call, and keeps it beside the file. The text model reads the text of an HTML file instead of its markup. A PDF still reaches the model as the file itself, and agents still receive the original. An upload can now take a few seconds, at most about 20. A scanned, broken or encrypted file is accepted without text.
- **More room to read.** The arrows between texts and files now float in a small pill over the lower edge instead of taking a row. Over a text or PDF it hides while you read on and returns when you scroll back or reach the end. Over an HTML page it turns faint after two seconds.
- **Delete a file for good.** The file, its text and its sheet go everywhere. Messages show "File deleted". Files stored before this update stay plain downloads.
- **Deleted new cards keep their line.** Deleting a text or file that appeared while the conversation was open could remove its card without leaving "Text deleted" or "File deleted".
- The native archives are about 4 MB larger, for the PDF viewer and for reading text from files.

### Inbox and conversation

- **What you saw in the conversation counts as read.** A notice, a question or a result no longer stays under **New** after you looked at it in the open conversation. Its line has to be on the screen for about a second, on a visible page and with nothing over it, such as a text, a menu, settings or the full-screen call. A folded message counts with its line. An agent result inside a tool row counts once you open the row. An entry you marked unread stays unread.
- **What you marked unread stays unread.** Read and unread are now kept in one place with one rule. An entry you marked unread stays that way until it has a new version or you mark it read. Opening it again, the assistant fetching it or a typed message that repeats it no longer marks it read behind your back. A result that only went silently to the voice model, and that you neither heard nor looked at, stays unread.
- **Messages from other sessions are folded.** A reply of another session and a notice sent from outside are now one line with the sender, the start of the text and the time, tinted in the accent colour with a stripe on the left. A tap opens the full text. An open question stays in full, and pictures and files stay visible. A task result can name who answered in `structuredContent.sender`, and the line then shows that name, with the server's name inside. See [who answered](docs/backchannel.md#who-answered). Messages stored before this update keep their old look.
- **A loaded skill is easy to see.** Loading a skill now has its own row with a book icon, outside the folded group of tool calls: "Loaded skill <name>", or "Couldn’t load skill <name>" when it failed. A tap shows its short description and the details. A direct read of a listed `SKILL.md` counts too. Calls stored before this update show the row for `skill_load` without the description. **API:** a `toolEvent` of a transcript entry can carry `skill` with `name` and `summary`.

### Tools and MCP servers

- **Tools of connected servers are there from the start.** A voice model often did not find a tool it first had to search for, such as asking another session. Open Voice Harness now reads the catalogs when it prepares a conversation and offers their tools directly to GPT-Live and Gemini Live, within 32 KiB; larger catalogs stay reachable by search and `mcp_call`, and the search tool says which servers have more. The tools of Open Voice Harness always come first and complete. Optional fields and field descriptions now reach the model. **Configured stdio servers now start when a conversation is prepared.** Imported ones still wait to be named. A `tools.enabled` list with `mcp_call` now also covers the direct tools.
- **One search finds any connected tool.** A large catalog took three to four steps: list the servers, list the tools, look one up, then call it through `mcp_call`. `mcp_discover` now searches all servers at once and returns the five best matches with their arguments. A match is added to the tool list first, so the model calls it by its name, also in typed chat and the built-in agent. `mcp_list` is gone. An allowlist that still names it starts as before, and the entry does nothing. Add `mcp_discover` if it is missing and the model should list or search servers. A call to a tool that does not exist now answers `failed`, not sent, with the next step. A wrong agent name no longer adds advice to search the MCP servers.
- **The tool search finds the obvious tool.** A request such as "linear get issues" or "linear search issues" now names `ListIssues` first. Before, it was not among the five matches, because a verb such as "get" counted more than "issues". General verbs now count less than the thing they act on, a word and its plural are the same, a short exact name beats a long one, and the name of the server you chose changes nothing. The same ranking finds skills.
- **Asking another session by name.** A voice model that took the name of a session or MCP service for an agent now gets told to search the MCP tools, instead of reporting it as unreachable. `agent_submit` offers only your configured agents.
- **A call no longer waits for an MCP sign-in to be renewed.** When an MCP server states how long its access lasts, OVH now renews it in the last third of that time, beside the request that noticed it. That request goes on at once with the access it has. If the sign-in service is down for a moment, the old access stays in use until it expires, and OVH tries again after a pause. Only requests start a renewal, so an unused server is left alone. A refused renewal no longer deletes a newer sign-in that another OVH process stored meanwhile. A renewal by the command line or another connection no longer reconnects, which ended the requests in flight. Servers that state no lifetime behave as before. See [renewal of a sign-in](docs/mcp-clients.md#renewal-of-a-sign-in).
- **A short server error no longer makes a request "unclear".** When a session server answers with an error such as HTTP 503 and OVH repeats the request by itself (`idempotency_keys`), the assistant now learns that it is being repeated and no longer says that it may have arrived. The call waits for its reply in the conversation, and the reason names the HTTP status (`http_503`) instead of `connection_lost`. A call that was left `unknown` is no longer unknown once the server has answered the repeat.
- **An agent task with an unknown outcome no longer reads as failed for another server.** When OVH hands work to another OVH over MCP and that one restarts while the work runs, the result now says that the outcome could not be verified and that a repeat is not safe. Before, it said the task failed, which invited a second run. **API:** the `error` of a `failed` protocol task can carry `data` with `outcome: "unknown"` and a `note`. See [agent jobs](docs/backchannel.md#agent-jobs).
- **Large tool catalogs load without stalling the server.** Each tool of a connected server cost one database write while its catalog was read, which also happens when a conversation is prepared. A catalog is now stored in one write.
- **Tools ask only for what they need.** Every built-in tool field was mandatory, and models made up values for the ones they did not use, such as an ID for a text that did not exist yet. Unused fields are now left out, and `null` means the same. Gemini Live gets every schema as written. GPT-Live's Responses backend gets `strict: false` for a function with optional fields, because OpenAI would otherwise make them mandatory again. `functionStrict = true` still works. Connected MCP servers keep their own schemas.
- **Every built-in tool says what each field takes.** Models filled some fields by guessing, for example the name and arguments of a call to a connected MCP server. All input fields of Open Voice Harness's own tools now carry a short description, also for outside MCP clients. Tools behave as before. The declarations are about a fifth larger.

### Agents

- **Add OpenCode and Goose with one tap.** Settings, Agents lists them next to Claude Code, Codex and Pi when their program is installed. Neither needs Node.js, and both run with the configuration you already have. Agents that are not installed wait under **More agents** with a link to their maker; OVH installs nothing. Goose starts only with a provider and a model: a task or the agent page now says so and how to set them. Without a sign-in or key, OpenCode runs tasks on its own free models.
- **A key of its own for each agent.** An agent such as Pi, OpenCode or Goose can run with its own key, for example for OpenRouter, that no other agent gets. Enter it on the agent's page in Settings, or declare `env_secrets` in the profile. The value is read just before the process starts, is never shown again and is redacted from what the agent writes back. A missing key starts nothing and the task says which one. See [keys per agent](docs/runtime-contract.md#keys-per-agent).
- **Model and thinking per agent in Settings.** Open an agent under Settings, Agents, and pick its model from a searchable list and its thinking level. Both start on "Agent default", where Open Voice Harness sets nothing. A model named in a task wins over the setting, and the setting wins over `acpSession` in the profile. A saved model that the agent no longer offers fails the task instead of switching. A signed-in operator can change both from anywhere. Opening the page starts the agent once without a prompt to read what it offers. The other agent settings moved under **Advanced** on that page.
- **Model and effort for one task.** Say "start Pi with GPT 6.2 Sol, effort medium" and that task runs with them. Outside senders pass `model` and `effort` with `agent_submit`. Open Voice Harness matches the name against what the agent offers. When several models fit, or none does, the task stops before the prompt and you are asked. Status, result and task details name the model and effort the agent reported. Name nothing and the agent keeps its own configuration. The built-in agent runs the model of its profile and refuses another one. OpenCode remembers the model for later sessions unless its configuration names one.

### Setup and updates

- **v0.14.0 updates to this release in one step.** OVH starts with every line that v0.14.0 accepted, keeps your conversations and your settings, and says at startup and in `ovh doctor` what you can delete. A line that changed its name is read as its successor. Reading an old line allows nothing that was off and drops no cost limit. Saved browser settings lose only the removed lines, so a saved voice and cost limit stay. The next release no longer reads these lines. Update one release after the other. See [update from the previous release](docs/runtime-contract.md#update-from-the-previous-release).
- **Before you update from v0.11.0 or earlier:** start v0.14.0 once, then update. A new database is now created directly at schema 21, and OVH no longer upgrades a database below that. It rejects such a file, leaves it as it is and prints the command that installs v0.14.0 beside your installation. Databases from v0.12.0, v0.13.0 and v0.14.0 open unchanged.
- **A hint when a new version is out.** `ovh` now looks for a newer release on GitHub when it starts, and then at most once a day. The start page shows the new version with a link to its notes and the update command for the computer that runs OVH. Dismiss it and it stays away until the next release. It never appears during a call. `ovh` also prints one line at a terminal. **Check for updates** in Settings turns all of this off.
- **`ovh setup` offers the key from your environment.** With `OPENAI_API_KEY` or `GEMINI_API_KEY` set, it asks to use it for the service you chose, like the setup page. It saves the name of the variable, never the value, so set the variable wherever you start OVH.
- **An unknown field in the configuration is named.** The message shows the path of the field, never its value.
- **Unpacking a locally built archive on Linux no longer prints tar warnings.** An archive built on a Mac carried macOS file attributes.
- **A call log that shows where an answer got lost.** The log now holds which tools the model was offered, when each step of a WebRTC answer arrived in the browser, and every time the page muted, lowered or restored the voice or paused or replaced the microphone, with the reason. Only tool names, sizes and digests are stored, no instructions or arguments. Calls behave as before. The WebRTC count named `rendered` is now documented as computed, not as proof that anyone heard it.

### API

- **API:** `POST /v1/inbox/seen` reports up to 50 entries that were on a visible page, with their revision. It marks exactly those read and keeps an unread choice. The browser uses it for opened texts and opened inbox entries, and sends a report again after a lost connection or a server restart. `read-state` and `read-all` stay the user's own choice.
- **API:** the documentation of `changedBy.name` of an artifact is corrected. It is the name to show, which a sender can choose with `sender`, and no confirmed identity. The behavior is unchanged.
- **API: the old audio format fields are gone.** Adapter descriptors no longer have `audio`. In Live capabilities `outputSpan` is gone and `audio` is now `true` or absent instead of a format. Playback receipts no longer take `missing`, `state`, `status`, `evidence.attribution`, `evidence.endConfirmed`, `evidence.deviceKnown` and `evidence.uninterrupted`, which only ever held one value. A voice client that still sends them is refused, so reload a page that stayed open during the update. `ovh report` still reads receipts stored before. Calls behave as before.
- **API: two deprecated entries are gone.** `GET /v1/settings/rule-files` is removed, use `GET /v1/settings/instructions`. The inbox read parameter `older_before` is removed, pass `nextCursor` as `cursor`, whose `resultsBefore` bounds the older results. While OVH is Alpha, operations, fields and parameters are removed without a notice period.
- **API:** agent targets no longer carry `voiceWork`, `voiceWorkLocked`, `inheritsHandWork` or the voice value `ask-to-enable`, and capability changes no longer take `voiceWork`. The tool mode `client` and the call control source `dispatcher` are gone.
- **API:** the voice `transport` field is gone from conversation selection, usage groups, live voice selection and effective settings, and `transports` from the adapter descriptor.

### For contributors

- **A release needs the core flows with live models.** The release workflow now stops unless every live provider has a passed result for the current code. `bun scripts/release-gate.ts` names what is missing, stale or failed and costs nothing. See [Release check with live models](docs/release-live-check.md).
- **A check for tool choice with live models.** `bun tests/live/tool-choice-probe.ts` speaks requests into a real GPT-Live or Gemini Live call, or types them with `--input typed`, and scores whether the right tool got the right values, under a cost limit you set. It runs only when you start it. See [Tool choice with live models](docs/tool-choice-probe.md).
- **The release check now covers the start of the first answer.** A version goes out only when the first answer of a call began at its first word with each provider, spoken, and the playback element of the app played from the first sound on. A change to how the media connection is set up makes those results stale. The cost limit of the check counts an upper bound for each run by the cause of what a provider left open, not a flat amount, so a full check fits under 5 USD. See [release check](docs/release-live-check.md).
- **The release check now covers an interruption and a lost connection.** A version goes out only when, with each provider, an answer stops for a voice that speaks over it and the new question is answered, and when an answer goes on without a gap after two seconds without a network. What counts is what the caller could hear, not the transcript. A change to how the media connection is set up makes these results stale. See [release check](docs/release-live-check.md).
- **The release check watches more of a call.** A change to how transcripts and provider failures of a call are handled, how a call is restored or ends, or how the page loads audio, plays the ready sound, recovers audio and mutes the microphone now makes the recorded results stale. Before, such a change left them valid. See [release check](docs/release-live-check.md).
- **Lost connections are tested with the iPhone's rules.** The tests run a call through network drops against the audio rules in WebKit's source. Cases that still fail are marked as expected failures.
- **For contributors: CI no longer fails now and then without a product fault.** Several tests waited for a fixed time, or for something that could never come on a slow runner. They now wait for the condition they check. The WebKit system packages are cached, their download is limited in time and takes another mirror if the first one is too slow. No test was removed.
- **Pull request checks finish sooner.** GitHub runs the browser tests in four parts instead of two, and fills them and the integration parts by the measured time of each test file.

## v0.14.0

This release puts texts, pictures and files into the conversation. You can read a draft during a call, change it by voice and pass it on word for word. You can also end the call by voice, and choosing Google Gemini now gives you Gemini Live 1.

### Highlights

- **Texts on screen during a call.** Ask for a draft and it appears next to the conversation, on a phone as a sheet with the call keys still in reach. Say what to change and only that passage changes, marked for a moment. Undo takes the last change back.
- **Passed on word for word.** When you send a shown text to another session, an MCP tool or an agent task, Open Voice Harness puts the exact text in itself. No model retypes it.
- **Your agents can join in.** Other agents can put texts on screen, revise them, and send pictures and files over MCP or REST. The file content never passes through a model.
- **Pictures inside a text.** A post can carry its image. A tap enlarges it.
- **Delete a text for good.** Use the trash button, ask the model, or let the agent do it. The conversation keeps one quiet line "Text deleted".
- **Hang up by voice.** Say it, and the model speaks its last words and ends the call. It can also turn off your microphone, or its own sound off and on. Only you can turn the microphone on again.
- **Gemini Live 1.** Google Gemini Live uses `gemini-live-1` by default. OpenAI GPT-Live remains the default provider.
- **Better titles.** The title of a voice conversation is made after the call, from the whole call.
- **Shorter answers.** The voice model gives the result first and details when you ask. Several decisions come one at a time, and a result that belongs to another topic waits until the current one is finished.

Tested in real calls on an iPhone: texts, pictures, files, call control and titles with GPT-Live, and conversation, interruption, MCP requests and call control with Gemini Live 1. Android and Safari on a Mac were not tested with Gemini.

### Before you update

There is no database migration.

- An adapter with its own `tools.enabled` list needs `artifact` in it to show texts and `call_control` to act on the call.
- A Gemini model you saved in settings or a profile stays in effect. Choose `gemini-live-1` there to switch.
- If you edited `profile.strings.history_boundary`, add the sentence about `history` records.
- A client with a closed validator must accept:
  - `art_` records, `artifact` in the snapshot and the conversation view, and `previous`, `lastEdits` and `received` on artifacts
  - `artifactId` and `artifactDeleted` on transcript tool events, and the tool name `artifact_create`
  - `sender` on attachments and transcript entries, and `files` on message records and inbox details
  - the inbox entry kind `artifact`, the count `counts.artifact` and `unreadTexts` in the `conversation_updates` overview
  - the audio message `key`
  - the event `artifact.deleted`, and the `undo` and `delete` actions of the `artifact` tool
- When a text is deleted, `conversation.transcript` events arrive again with their existing `sequence`. A client must replace the stored entry of that sequence, and refresh cached views on `artifact.deleted`.
- A retry of erased content now fails with "Idempotency key belongs to deleted content".

### Texts and files

- "Files" is now "Texts and files". It lists every text of the conversation above the files and marks the one on screen and the unread ones. An opened text has arrows to the previous and next.
- A text that another agent creates or changes waits as unread in the inbox, under "Texts", until you had it on screen or the model got its wording.
- The model can open a text by its name when it is not on screen.
- Deleting a text removes its wording from the stored conversation data. What was said about it, copies already sent elsewhere and its pictures and files stay. A model that has just read the text knows it until the request or the call ends.
- Other agents can send pictures and files as a message, up to 10 at a time. The conversation shows the sender, the text and each picture or download.

### Calls

- The model looks up an MCP tool once and then calls it directly.
- A request to another session is announced once, when it is sent. The model speaks again only if sending fails or the answer arrives.
- "Sound off" now silences the voice on an iPhone. Before, the key showed that the sound was off while the voice of a WebRTC call stayed audible.
- Call control happens at once, without asking back.
- An answer you interrupt no longer gets an "Interrupted here" line.
- With GPT-Live, a silent success no longer makes the voice model start a request again.
- A title you chose yourself stays. Each later call updates a title the model made. Typed conversations are named as before.
- A call no longer resumes its Gemini connection from a point before a silent context update, so the update is not lost.
- When the model writes malformed arguments for an MCP tool, it learns that nothing was sent and can repeat the call.
- The line under the header no longer flashes for every tool call. It still names a running agent task and anything that waits for you.

### Typed messages

- A request that the model carries out with a tool no longer ends in "Text model returned no answer". It says "Done." when there is nothing to add.
- Asked what is open, the model no longer takes this conversation for all of your work.

### Google Gemini Live on an iPhone

- The voice now plays through a media element, so the phone can remove it from the microphone. Before, the model heard and interrupted itself on the speaker.
- While the first six seconds of the voice play, the microphone is silent. During that time only the Interrupt key stops the model.
- The voice no longer gets quieter by itself.

These changes do not affect GPT-Live.

### Connections to MCP servers

- A server whose session expired reads as `idle`, and the next call opens a new session at once.
- A short network failure while a sign-in is renewed no longer looks like a lost sign-in.
- A sign-in no longer gets lost when a request is cancelled while it is renewed.
- When the model calls an MCP tool it has not looked up yet, it learns that nothing was sent and what to do next, instead of telling you that the recipient is unreachable.
- MCP tools reload during a call on both Gemini Live models.
- A request that stays open for a long time is checked less often. The interval grows to 30 seconds. It is longer when the server asks for that or after errors.

### Interfaces

- New MCP tools: `artifact_create`, `artifact_read`, `artifact_edit`, `artifact_delete`, `file_upload`, `file_download` and `call_control`. `notify` takes `files`.
- New REST routes: `POST /v1/artifacts`, `PATCH` and `DELETE /v1/artifacts/{id}`, `GET /v1/conversations/{id}/artifacts`, `POST /v1/files`, `GET /v1/files/{file_id}` and `POST /v1/call/control`.
- New instructions you can change or empty in `profile.strings`: `artifact_instructions`, `decision_instructions`, `speaking_style_instructions` and `result_timing_instructions`.

## v0.13.0

This release makes calls calmer and more dependable, above all on a phone. Call sounds no longer crackle, noise around you no longer cuts the answer, and you can hear when the model is still working. The browser stays in step across devices.

### Highlights

- **Clean call sounds on iPhone and iPad.** The dialing and connection sounds wait until the phone has switched to call mode, at most 4 seconds, and play more quietly. Before, they crackled, most of all with Bluetooth headphones. If the call connects first, the dialing sound is left out.
- **Hear that work goes on.** A quiet tone tells you that the model is still working on your request while nobody speaks. Lasting silence means it is your turn. Switch it off with "Working sound" in the model panel or in Settings under Sounds.
- **Noise no longer cuts the answer.** The browser stops for your voice once your words are recognized. Sound without words makes the answer quieter at most.
- **Long calls grow more slowly.** The thinking model reads one line per tool and asks for the full description only of the tools it needs. A very long call can still reach a provider's per minute limit.
- **Answers reach typed requests.** When you type a request to another session or a server that answers later, the reply now appears in that conversation. Before, only requests from a call got it.
- **Pictures in the conversation.** Images from MCP tools and from Claude Code and Codex appear at their result. A tap opens them large.

### Before you update

- A client with a closed validator must accept the server message `work`, the sound key `working`, the event `conversations.changed` and the reason `server_unreachable` in `mcp.observation`.
- A client that sends audio `clear` messages must no longer send `speechEvidence: "sustained"`.
- Clients of `GET /v1/events` must ignore comment lines, as SSE requires. An idle stream now sends `: ping` every 15 seconds.
- A transcript read with `latest`, `before` or `around` counts messages in `limit` instead of stored entries, so it can return up to 1000 entries.

There is no database migration.

### Calls

- After a provider error, such as an overloaded server, the call no longer counts as working until it ends. Notices are spoken again and the working tone stops.
- If you say something new while work still runs and no answer starts within about eight seconds, the model gets one reminder to answer or give a short update. The work goes on. An empty `profile.strings.reply_recovery` turns it off.
- A call to an MCP server that refuses the connection now says at once that the server is unreachable and that nothing was sent. If the server returns during the call, the model learns it silently. A server behind a proxy that answers with an error page is still reported as an unknown outcome.
- A lost response of a tool marked `readOnlyHint` is `failed` and repeatable instead of `unknown`.
- The 10 second echo warm-up on iPhone and iPad is gone, because it only held back a stop that no longer exists.
- Replace the working tone with your own file through `profile.earcon_assets.working`.

### On the phone and in the browser

- Back closes the open drawer, Inbox, Tasks, Files, Usage, picture or dialog first and stays in the conversation. A running call goes on.
- Older messages load by themselves, one page per scroll up, and the message you read stays put.
- Without a connection a narrow line says so within a few seconds, also outside a call. The app connects again as soon as the network returns, or on "Try again".
- A conversation or list that could not be loaded offers "Try again". What is already shown and your draft stay.
- A second tap right after "Send" no longer starts a call.
- After archiving a conversation, "Undo" stays for 10 seconds.
- Tables, task lists, strikethrough and bare links are formatted in the conversation, the inbox and task output.

### In step across devices

- Archiving, pinning, moving, renaming and deleting conversations and changing folders shows in every open browser, also after a reconnect.
- A saved setting shows on every other open settings page and model panel. An entry you have not saved stays.
- The inbox no longer misses a change made while the page was connecting.
- A new conversation gets its title in the list with your first message, also when the title model is off.

### Interfaces

- `mcp_discover` lists each tool as its name and one sentence. The new `tools` argument returns full descriptions. The last 16 named tools keep a direct declaration, all others are called through `mcp_call`.
- Error diagnostics name the affected response and delegation when the provider does. Browser diagnostics report the audio time a call sound lost as `lostMs`.
- MCP messages may be up to 32 MiB (was 1 MiB) and agent protocol lines up to 64 MiB (was 4 MiB), so screenshots fit.

## v0.12.0

This release makes the round trip between a call and your agents reliable and much simpler. It removes a lot of machinery and breaks several interfaces on purpose, without a transition period. Read "Before you update" first.

### Highlights

- Replies from agents arrive on their own. When a task you started in the call finishes, its full text enters the model's context at once, and the model mentions it at the next pause. The model no longer has to poll.
- The message queue can no longer get stuck. A message holds the queue only while the model answers it. A rejected or failed provider response frees it at once.
- Notices from your sessions are spoken during a live call. A `notify` without a task is announced at the next pause with its sender. Without a live call nothing is spoken and no model request starts.
- Two tools instead of ten. The voice model answers with `answer` and reads state with `status`. The ID prefix names the target, so the model no longer has to pick the right tool for each source.
- A rejected MCP call says why. The error names the unknown, missing or wrongly typed field, so the model can correct a misspelled argument.

### Before you update

- Remove `transcript_proof` from every server table in `mcp.toml`. A file that still sets it is invalid and is skipped as a whole.
- A hand-written profile with `profile.tools.enabled` must list `answer` and `status` instead of `request_answer`, `ask_answer`, `inbox_answer`, `agent_steer`, `agent_tasks`, `agent_status`, `agent_result`, `mcp_tasks`, `mcp_result` and `inbox_read`. Lists saved by Settings are rewritten on the next start.
- An MCP server that set `_meta.ansage` on a task receipt must set `_meta.announcement`.
- A sender with open work in several conversations must pass `conversation_id` or `task_id` with a standalone message.
- The update migrates the state database to version 21. The usual backup runs first.

### Breaking changes

All of these are removed without a deprecation period.

- Spoken approvals are no longer checked against the user's words. Removed: `params._meta["ovh/userTranscript"]`, `GET /v1/sessions/{sessionId}/transcript`, the token grant `transcript:verify` and its CLI commands.
- Message delivery has three stages: handed off, accepted by the model, interrupted. Message states `heard`, `context_accepted` and `uncertain`, the receipt outcomes `transportAccepted`, `modelRead`, `attributed`, `played`, `uncertain`, and `DeliveryEvidence` are gone. The model's acceptance also marks an inbox entry read.
- Per-sender message grants are gone, including `ovh message-access`. A valid bearer credential is the whole permission to send `notify` and `ask`. The incoming webhook reaches the selected conversation.
- Late signals are told apart by the call ID, the provider connection and the playback epoch only. The delivery, message and next-call counters and the `beforeResume` rewrite are removed.
- The settings API uses the permission key `status` instead of `mcp_result` and `mcp_tasks`. `conversation_updates` no longer returns `answerTool`.
- The fixed 20-second deadline for a handed-off message is gone.

The built-in agents (`agent_submit`, ACP with Claude Code and Codex) are unchanged.

### Fixed

- Progress of a finished task no longer reads as current in other conversations.
- A conversation can select any text model that its connection offers.
- Settings show the same tool permissions as a call.
- Automatic titles no longer depend on a fixed list of greetings, and a title is kept when the provider reports no token counts.

### Internal

- No production file exceeds 400 lines. The limit is now enforced.
- A new end-to-end test covers the round trip between call, MCP server and session.

## v0.11.0

Calls now use GPT-Live 1.2 by default, and writing on a phone got much better. You can pick the voice and how long the model waits before it replies, right beside the call model.

### Try it

- Open the model panel beside the message field. Under **Call**, choose a **Voice**. Voices for your call language come first.
- With GPT-Live 1.2, set **Pause before replying** to **Longer pause** if the model answers before you finish a thought.
- Start a call. Both choices apply from the next call.
- On your phone, paste a long text into the message field, scroll inside it and add a line with Return.

A maintainer used GPT-Live 1.2 with the German voice Nuri in a call from an iPhone in Safari, including an interruption and several tool calls. Photos, reconnecting and notices between calls were checked with GPT-Live 1.1 for v0.10.0, but not yet with 1.2. Pasting several copied messages was confirmed on an iPhone. The new message field was tested in automated browsers, but not yet on a physical phone.

### Upgrading from v0.10.0

The runtime database stays at schema 17. This update runs no migration and therefore makes no automatic backup.

- If you never chose a GPT-Live model, your next call uses GPT-Live 1.2. A saved choice of GPT-Live 1.1 or 1 stays as it is.
- If OpenAI rejects the call, OVH does not switch models by itself. Check your API key, or select GPT-Live 1.1 in **Settings > Models** if your account has no access to 1.2. Only first-time setup saves 1.1 for you, with a notice, when your account lists 1.1 but not 1.2.
- GPT-Live 1.2 audio has the same listed price per minute as 1.1.
- On touch devices, Return now adds a new line and the arrow button sends. On a desktop, Enter still sends. Cmd+Enter and Ctrl+Enter send everywhere.
- OpenAI plans to shut down GPT-Live 1 on June 1, 2027 and recommends 1.1 as its replacement.

### Added

- GPT-Live 1.2 for calls over WebRTC and WebSocket. Its video input is not supported yet.
- **Voice** and **Pause before replying** in the model panel. The pause appears only for GPT-Live 1.2. The setting is `speechEagerness` with `low`, `medium` or `high`. Leave it unset to use the provider default.
- Ten more built-in GPT-Live voices, for a total of 48. The voice list groups them by language where OpenAI documents one. A custom voice ID stays selected.
- **Clear text** in the message field for longer messages, with **Undo clear** for a few seconds. Attachments stay.
- Live settings responses can include `language` and `accent` for a voice.

### Changed

- Longer messages use the full width of the message field, with the buttons in a row below. The field grows with the text and then scrolls by itself.
- You can send another message while a reply is running. During a reply, the button on the right shows **Send** when the field has content and **Stop** when it is empty. The server queues the message.
- Cost estimates use the price of the GPT-Live model in use.
- A rejected GPT-Live 1.2 call now explains what to check.

### Fixed

- The message field, the header and the send button stay visible while the phone keyboard is open, also outside a call.
- Swiping up during a call no longer pulls you back to the end while the transcript grows. The view follows again when you scroll to the end, tap the arrow button or send a message.
- Pasting several messages copied from another app into Safari or Chrome on an iPhone now inserts all of them, not only the first. If the browser denies access to the clipboard or you keep typing before they arrive, only the first message is inserted.
- Pasting text together with files keeps both.

## v0.10.0

Calls now hold up better on a phone. A short network loss or an accidental reload no longer has to end the call, the hangup tone plays in silent mode, and spoken notices that arrive between calls are read at the start of your next call in that conversation.

### Try it

- Open OVH on your phone, start a call and open **Full screen call** for large Mute, Sound, Interrupt and End keys.
- Turn on airplane mode for a few seconds, then turn it off. When the network returns, the call reconnects by itself as long as its recovery window is open.
- Send a photo during the call. OVH asks the voice model for a short spoken reaction, and the full answer stays in the conversation as text.

A maintainer checked the reconnect, the photo and the hangup tone with GPT-Live in Safari on an iPhone. If Safari reloads the page, tap **Resume** to take the call back.

### Upgrading from v0.9.0

OVH backs up the runtime database before upgrading it from schema 15 to 17. Both migrations only add an index and a table. To return to v0.9.0, follow [restore old data after an update](https://github.com/oborchers/open-voice-harness/blob/v0.10.0/docs/restore-after-update.md). Changes made after the backup will be missing from the restored copy.

Check these changes in behavior:

- Notices and questions that other clients send for speech after a call are now read at the start of the next call in that conversation. Silent notices stay silent. Turn off **Read missed notices** in the model panel to hear the others only on request.
- Repeating a tool call after a lost MCP task receipt now requires an entry in `idempotency_keys` for that server, mapping the tool to its key argument. `ask_session` and `ask_chief` no longer qualify by name. Without an entry, an unclear outcome stays unknown and the call is not repeated.
- `inbox_read` changed for integrations that read its recap. It lists only unread results and open questions, newest first, and `total` counts those. The `olderUnread` block is gone and list offsets are ignored. Continue with `nextCursor` as `cursor` until it is null, and use `history` for entries already read.
- A typed message keeps the route it was accepted for. If it was accepted for a call and that call ends before delivery, the message is marked as interrupted and is not sent to the text model.

### Added

#### Calls

- Turn the speaker output off and on with the **Sound** key without changing the microphone.
- Hear a dialing tone while a call connects, and matching tones for warning, recovery, standby and wake. Each can be turned off in the sound settings.
- Choose whether missed notices are read with **Read missed notices** in the model panel. The setting `betweenCallMessagesSpoken` is on by default and applies from the next call.
- If no answer starts within about eight seconds after you speak and no tool is working, OVH asks the voice model once to answer, where the provider supports it. An empty `profile.strings.reply_recovery` turns this off.

#### Conversations

- Link to a conversation with **Copy link**. The address `/c/<conversation ID>` survives a reload and works with Back and Forward. Opening a link shows the history and never starts a call.
- Long conversations open at their end with the newest 50 entries and load older ones as you scroll. A round arrow button jumps back to the end. `GET /v1/conversations/{id}` accepts `latest=true`, `before` and `around`, and returns `previousCursor`.
- Unsent text comes back after a tab reload, separately for each conversation. It is never sent by itself. Attached files must be added again.
- Choose the model and thinking level for calls and for typed replies in one panel beside the message field. A thinking level for typed replies applies to one conversation. `PUT /v1/conversations/{id}/text-model` accepts `reasoningEffort`.

#### Integrations and diagnostics

- Report tool calls to your own OpenTelemetry receiver. This is off by default and excludes arguments, results and transcript content.
- Set `diagnostic_context = true` for an MCP server to send it a `traceparent`, the call ID, the conversation ID and references to at most ten recent attachments. During a call these are the attachments of that call, otherwise those sent since the last answer. References include the absolute file path but no file content. This is off by default.
- Browser events such as network loss, page reload and skipped tones now appear in the local session diagnostics. Local reports show connection loss and recovery for each MCP server.

### Changed

- **Full screen call** is redesigned for use in a car, with Mute, Sound, Interrupt and End as large keys in two rows. Switching views keeps the call and its connection.
- The call bar keeps Mute, Sound, Interrupt and End in fixed places. **More** in the header opens Inbox, Tasks, Files and Usage. The theme moved to **Settings > Device**.
- The phone key in the message field is the one way to start a call in a conversation.
- For typed messages and images answered by the text model during a call, OVH asks the voice model for a short spoken reaction. The full answer appears once as text.
- The inbox is split into **New** and **Read** with a count for each category. `GET /v1/inbox` accepts `readState`, and `GET /v1/inbox/status` returns `counts`.
- An inbox entry becomes read when a model retrieves it, when the voice provider confirms receiving it, or when the voice model starts speaking again after receiving it in the same call. Read does not mean that you heard it.
- Usage shows amounts rounded to cents. Tap a line for the exact value.
- Browsers cache unchanged app files, so repeated starts load less data.

### Deprecated

- `inbox_read.older_before` remains accepted as an alias for `cursor.resultsBefore`. Use `cursor` instead. Earliest removal: 2027-01-18 (UTC).

### Fixed

#### Calls

- A call reconnects without a tap when the network returns within its recovery window. Temporary provider errors no longer end it, and the fixed limit of ten reconnects is gone. `recovery.maxRenewals` still sets a limit if you want one.
- Reloading the tab no longer ends the call. Closing the tab ends it after `recovery.leaveSeconds`, 20 seconds by default.
- On iPhone, speech from the loudspeaker is less likely to return as your own words, because Safari can now apply its echo cancellation to it.
- The hangup tone plays before the microphone is released, also in silent mode on iPhone.
- The microphone continues after unmuting without **Resume audio**.
- The note about audio that could not be replayed disappears after the next spoken turn or five seconds.
- Pulling down during a call no longer refreshes the page.
- Text-model answers to your own input no longer reach the voice model as a message from someone else. For an image without text, the voice model now waits for the answer instead of commenting on the upload.

#### Results and tools

- Work that was already sent to an MCP server continues after hangup. Its result arrives once in the original conversation.
- An expired MCP session no longer removes the server's tools during a call. OVH renews the session and repeats only a call that the server directly rejected.
- When a request to another session fails, the model names the failure. It offers a retry only after a confirmed failure and no longer starts a local agent as a silent replacement.
- Text answers cut off by the provider's output limit are marked as incomplete.
- Inbox and history catch up by themselves after a lost connection.
- A new guide explains what the automatic database backup covers and how to return to an older version.

## v0.9.0

Give an agent a task by voice, hang up, and ask for the result in a new conversation. The result stays with the original conversation. Open Inbox to see what finished, what needs an answer, and who sent each update.

### Try it

- Start a conversation and choose a working folder for a local coding task.
- End the call while the agent works. Later, ask “What finished while I was away?” in another conversation in the same working folder.
- Open the result in Inbox to return to the original conversation. Marking an item as read leaves open questions unanswered.

You can also choose a text model per conversation, organize and export conversations, and set daily or monthly cost warnings. Signed-in browsers can end a call on another device. Resuming the conversation starts a new call. Testing on a physical iPhone is still pending.

### Upgrading from v0.8.1

OVH backs up the runtime database before upgrading it from schema 4 to 15. Keep the backup. To return to v0.8.1, restore a compatible backup before starting the older binary. Changes made after the backup will be missing from the restored copy.

### Added

- Track personal inbox read status across devices and restarts. See a new unread count, mark an item unread again or mark the whole working folder as read. Opening a detail marks only that displayed revision. Earlier items retain unknown read status. Reading never answers a question or changes what notices the assistant can use. Speech keeps personal status unchanged until exact entry playback can be proven.

- Choose a text model in the composer for one conversation, including before its first message. Keep the choice across restarts or restore the profile default. Accepted messages, other conversations, calls and agent tasks keep their own model choices.
- Use authorized current notices from other conversations in the same working folder during relevant voice and text requests, including notices without a topic and notices already read. Optional topic filters remain available. Discovery preserves the source and validity without loading histories or waking a model on receipt.

- Load available models when opening Models settings or a model picker. Recommend the newest suitable major generation, keep saved older IDs effective, and distinguish an empty catalog from a failed lookup. Refresh explicitly to retry without starting a call or inference.
- Models settings explain live conversation, call reasoning and text replies beside their controls. Choose how typed messages reach an ongoing call beside text settings. Explicitly enable or disable summaries using an existing compatible OpenAI connection, and choose model titles independently while summaries stay off. Local titles remain the default.

- Open Inbox in the browser to inspect notices, open questions and recorded results. Remove outdated notices from the overview while retaining the original conversation and its delivery evidence.
- Keep Archive at the bottom of conversation navigation while folders and recent conversations scroll. Find and copy the full working folder path in Advanced settings. Key settings group shared sources and retain each use's access checks and separate-key actions.
- Receive a silent notice from an authenticated webhook with a grant for one conversation. Retry the same event without creating another notice, then ask what the source reported in that conversation.
- Ask about missed results and open questions from a new conversation in the same project. An explicit shared notice can inform a relevant request, such as a plan for today.
- Give a back-channel notice an optional validity period. Corrections and expiry update the current model context while the original notice remains in the conversation.
- Try a first voice question during browser setup. See who handles the call and may charge for it, then check the reply. Retry an unanswered call or explicitly skip the voice test.
- After the first answered voice call, optionally add detected Codex, Claude Code or Pi installations. Check the adapter and choose whether the assistant can hand it work.

- Configure API keys by provider and use. See which uses share a key before changing it, save an independent voice key locally, and explicitly check Live model list access without starting a call.

- Read direct API usage across conversations and restarts with `ovh usage`. The report identifies the payer and shows which amounts are estimates or have missing evidence.
- Choose optional daily and monthly warnings for direct API costs in Settings. Both are off by default. See reported amounts, estimates and gaps in the selected time zone while calls and other work continue.
- Set a shared conversation language and override it for a trusted working folder. See the language in effect and where it came from. Choose a microphone separately in each browser.
- Test the selected microphone and audio output locally before a call. Set call inactivity and duration limits for the working folder and profile and see the values in effect for the next call.
- In Advanced settings, retry a failed configuration load to see the active profile file. Open the existing call time limits in Models directly from Advanced.
- Reload a configured MCP server’s tool catalog from Settings. The result shows added and removed tools and when the call can use them.
- Add and check HTTP MCP connections in Settings. Disable new calls to one server while its accepted calls finish. Address changes take effect after the server restarts.
- Select a tool server for calls in the current working folder. Review the shared permissions for loading catalogs and using discovered tools, then reload the selected server’s catalog.
- See which local rule files are loaded, when they were read and which files have lower priority. Reload rules from Personalization for the next call, new text requests and new built-in agent tasks.
- Choose Pi, Codex, Claude Code and OpenCode skill roots in `profile.sources.skill_sources`. Shared and OVH skill folders are discovered by default. Existing explicit skill paths and name filters still apply.
- Personalization lets you choose and reload local skill sources, trace the selected file and see same-name alternatives. A running call keeps its original catalog and selection.
- Review and import one existing configuration per working folder. The same conversations, credentials and tool access remain available, and the original start can be restored. Named starts and commands remain supported through at least 30 June 2027.
- Choose a working folder for a local ACP task from a voice or typed conversation. Each task keeps its own folder, including when its ACP session is continued.
- Open a full-screen call view with mute, interrupt, hangup and pending questions within reach. Switch back to the conversation history without leaving the call.
- See the current call across signed-in browsers and end the displayed call from another device. The workspace shows the call's conversation, duration and connection state, and independent work continues after hangup.
- See the voice provider, model and transport of the current call in Models. Choose a supported combination for the next call or cancel a saved change while the current call continues.
- See which connections handle typed replies, call control, summaries and titles. Change supported models and reasoning effort, see which roles share a connection, and choose local titles without using a model.
- See total call time and estimated direct API costs for the conversation you are reading. The usage details show available measurements, pricing sources, billing routes and gaps.
- Copy the original text of a single spoken or typed answer from its transcript entry. If the clipboard is unavailable, the answer remains available for manual selection.
- Save a local copy of the runtime database before a schema upgrade, including when a token command opens it first.
- Run `ovh update` to refresh a verified installer-managed archive or see how to update a Homebrew or source installation. Restart OVH separately to use the update.
- In Settings → Updates, see the running version and how to install an available release. You can turn off the server’s background release check.
- See how agents run delegated work alongside the call's reasoning model. Tasks keep their original execution route in conversation history.
- Check a coding agent’s connection in Settings without submitting work. See the supported actions and billing route, allow local voice handoffs separately and choose a default for new tasks.
- Review who can use this server’s API and MCP under Access to this server. Create, renew and revoke local tokens, and change transcript verification while keeping the same token, messages and jobs.
- Grant individual local tokens and OAuth clients permission to leave notices and questions in one conversation. Use `ovh message-access preview` to review the transition for an existing installation. New credentials require a grant or an owned open task ID.
- Download a conversation's stored transcript as UTF-8 Markdown from its options menu. The file includes timestamps, speakers, tool activity and attachment references, with notes for interrupted playback and missing files.
- Rename any conversation from its options menu. A profile can also opt into one short topic title through a configured text or summary model.
- Organize conversations in named folders. Create, rename and remove empty folders, move conversations, and see their folder in search results. The organization is saved across devices.
- Pin a conversation to the top of the list or move it to the archive. Find archived conversations in search and restore them with their pin and folder intact. Calls and delegated work continue independently.
- Search saved conversation titles and messages in the current working folder. Open a match directly in the transcript while a call continues elsewhere.
- Open **Files** in a conversation to find uploads and files embedded in Agent Client Protocol results across the saved transcript. Repeated references share one row, with links back to their messages.

### Fixed

- Inbox rows separate sender and receipt or outcome time from the original conversation and its start time. Use existing local conversation titles, label untitled origins clearly, and keep source references in expanded details.

- Select and use Gemini Live with existing conversation rules when the profile has no separate prompt.
- Leaving an untouched empty voice field sends no change. Clearing a saved voice restores the profile or provider default and preserves other settings.

- Keep the new call connected when another browser reconnects late after its previous call ended. A browser that cannot restore its call stops recording and offers a fresh start through the existing call controls.
- Remove the static sign-in label, agent route menu and repeated settings scope pills. Timing and scope remain beside the relevant settings, and agent billing information stays in Agents and conversation history.

- Ask what happened while you were away in a returning call. The assistant can find saved agent and MCP outcomes and answerable questions in that conversation. Queued spoken updates wait for your request.

- Ask who sent a back-channel notice after switching from a call to text or reopening the conversation. Model context keeps each quote and distinguishes authenticated sources that use the same display name.

- Downloading an attachment whose stored content has been removed now returns HTTP 404. Same-name uploads remain independent.
- Process long, unbroken text in diagnostic messages without repeatedly scanning the same word for URL credentials.
- Start GPT-Live calls with large local rules by measuring the full setup and using the instruction reader when continuations would exceed the context budget. If the reader is unavailable and the rules cannot fit, report the cause without retrying.
- Starting OVH during an update now tolerates a brief database lock when another command opens the same history.
- Open Voice Harness loads one rule file per directory in its home and trusted project tree. The rule files view shows the selected files and whether they loaded.
- Tasks and reply controls follow the conversation being read. Activity in the selected conversation is labeled separately, and background work links to its transcript or result.
- Progress updates with the same key stay separate for each task. Identical back-channel questions can be matched to their original tasks and answered independently after hangup or restart. New task-linked messages require an open task. Existing clients can use the conversation ID for conversation-scoped messages where they already have access.
- Confirmed MCP tasks can deliver a result to their original conversation after days offline. Older tasks check the original server at a slower pace and stay open through network and sign-in interruptions.
- Adjacent tool calls share an expandable transcript group even when they run in separate rounds. Speech and late replies keep their place between groups.
- Retrying an accepted agent job, question, or notice after deleting its conversation no longer creates work or messages in the next conversation.
- Built-in agents send each model request once, including when a provider loses the response.
- Voice follow-ups use the capabilities of the specific agent task. Unsupported follow-ups leave the existing work alone, and a requested follow-up does not confirm delivery or execution.

## v0.8.1

Calls now have idle and duration limits. You can end a call from the server. Tool servers can verify cited entries in the user transcript.

### Added

- End the active call from the server with `ovh call end` or `POST /v1/call/end`.
- The idle warning offers **Continue**, sent as `keep_call`. Provider expiry reports `provider_expired` when it ends the call.
- MCP servers can opt in to verbatim user transcript proof from conversation tool requests. A direct loopback caller with `transcript:verify` can verify the proof recorded for a call and read the cited entries.

### Changed

- Calls end after 600 seconds without conversation activity or 7200 seconds of total time. The activity window for a planned provider handover is 300 seconds. Set each limit to 0 to disable it.
- An `expired` provider session ends the call unless a tool, agent or remote MCP task is still working.
- Paused calls ignore model output after the user idle deadline. Ongoing work can extend that deadline by up to 30 minutes.

## v0.8.0

Calls show a context ring, speech reads as whole blocks, tool calls collapse into readable groups, and typed messages stay visible after a call.

### Added

- The call header shows a context ring with the last measured share for GPT-Live and an estimated share for Gemini 4 Live. The details show the model, token limit, receipt time, and source.
- Tool events can include an optional `toolRoundId` for their execution round and an optional `displayName` from the tool catalog.
- Live `usage` events can include an optional `contextReading`. The audio channel carries the latest reading in a `context` frame.

### Changed

- Tool calls from the same round appear in one expandable transcript row with short descriptions and runtime status. An individual call opens directly.
- Speech joins into blocks per speaker. Late task replies appear at delivery time with a link that opens the original call details.

### Fixed

- Typed messages and their replies keep appearing in the conversation after a call ends, including messages sent with an image.

## v0.7.1

Session answers read as plain text, tool and agent activity shows as compact rows, and typed messages work without a separate dispatcher.

### Changed

- MCP Task replies arrive as readable text from the server in voice calls and the conversation view. The complete result stays available through `mcp_tasks`.
- The conversation shows tool and background agent activity as compact rows with expandable details.
- Conversation transcript entries support optional `toolEvent` metadata, including a call ID, agent task title and `waiting_reply` state, and an optional `toolDelivery` flag for delivery tracking.

### Fixed

- Typed messages can use the selected GPT-Live Responses model without a separate dispatcher. The composer shows the text route before sending, and image attachments reach models that support them. An explicit dispatcher still takes priority for separate text replies.

## v0.7.0

Questions to other sessions run as MCP Tasks, so answers reach the right conversation even after a hangup or restart.

### Added

- Voice calls receive an immediate acknowledgement from MCP Tasks tools. Answers arrive in the conversation that asked, even after hangup or restart. `mcp_tasks` lists outstanding work and `mcp_task_cancel` requests cancellation.

### Removed

- The linked session reply fields, the `session_questions` tool and database table, and `auth.reply_bridge_token_id` are removed. Existing configurations that still contain the old bridge setting start with a warning. Delivered answers stay in their conversations.

## v0.6.0

Calls recover from audio glitches, MCP servers sign in from the settings page, and existing databases upgrade cleanly.

### Added

- New setups enable the read-only List skills and Load skills tools. Profiles without a tool list include both by default, and the Tools page shows their status.
- Settings shows configured MCP servers, connection status and known access token expiry. Browser operators can sign in or out on the local or public address.

### Fixed

- `ovh mcp login` exits after saving the OAuth grant when metadata discovery falls back to another URL. Listing servers, signing out and starting browser sign-in report a timeout when the grant is busy.
- New and existing runtime databases follow the same SQLite migration sequence. Release fixtures verify that upgrades produce the same schema as a fresh install.
- An invalid or early audio frame no longer ends a call. Repeated failures can reconnect the browser or provider within retry limits. Deferred tools and open approvals survive reconnection. The session report records the cause and connection state without including frame contents.
- Browser audio WebSockets send keepalive pings within a configurable idle deadline. Set `server.audio_websocket_idle_seconds` to zero to disable the deadline and its pings.
- Runtime errors identify the error class and location in the session log and server log. Session reports flag internal errors and tools that fail repeatedly.
- `ovh doctor` checks the runtime database version, tables, indexes, and columns and suggests how to recover from schema differences.
- Tools and Agents show the active settings and their sources when opened through a public address. The pages are read only and explain how to change the profile on the server.
- Existing runtime databases gain the session questions table and missing indexes on startup. Conversations and other saved data stay in place.

### Deprecated

- Linked session replies through `in_reply_to` in MCP and REST `notify` and in message responses, together with the outbound `ovh_ref` and the Live tool `session_questions`, may be removed from 2026-12-14 (UTC). The replacement is the MCP Task result (`io.modelcontextprotocol/tasks`).

## v0.5.0

Calls keep talking while slow tools and sessions work in the background, and Ask first now covers commands and file changes.

### Added

- Slow tools report progress while the call continues. Tasks shows the running tool and elapsed time. The tool result arrives through the back-channel and stays in the conversation if the call ends.
- Voice calls fetch the first catalog page from configured HTTP MCP servers in the background. An explicit discovery still activates the tools.
- Sessions can answer questions from a voice call later. The response goes to the original conversation and can be heard during the call or when it next resumes. Ask which sessions still owe an answer to see the open questions.

### Security

- MCP rejects requests without an access context. Local requests retain their explicit permissions.
- OpenID Connect prefers configured account subjects and keeps existing verified email allowlists working with the configured issuer.
- Remote OAuth limits requests to authorization, registration, token and revocation endpoints, removes expired registrations periodically and supports optional expiration for newly issued confidential client secrets. Confidential client secrets keep their existing no-expiration default. Unused registrations still expire.

### Fixed

- Ask first now pauses built-in tools that run commands, change files or send local web requests. This covers calls, typed conversations and built-in agent tasks. You can allow or deny each action in the browser or during a call.
- GPT-Live sends the full skill and agent catalog to its Responses backend at startup, removing catalog paging before delegated tasks.
- Codex inherits workspace trust for the Open Voice Harness working folder and for explicitly trusted agent folders, including folders without Git.

## v0.4.0

A new settings page, a selectable reasoning model, and steadier voice calls on phones.

### Changed

- Settings are a page of their own at `/settings` with a new navigation, replacing the dialog. On phones it is a list, then one page with Back. A running call continues while you use it.
- API keys are entered on the settings page. `/settings/secrets` redirects there, and `POST /settings/secrets` keeps the same access rules.
- "Unlock more" is split into the Tools and Agents pages, and Sounds moved to Voice & audio.
- The start page no longer shows the working folder. Settings show the folder and profile.
- The app can no longer be shown inside a frame on another page, because keys are entered in it.
- With GPT-Live WebRTC standby enabled (`profile.idle.policy = "auto"`), inference now waits for speech at startup and after standby. OVH sends `wake_policy.type = "speech"` even when the threshold uses the provider default.
- GPT-Live can give natural listening cues on WebRTC and WebSocket. The voice settings identify speech sensitivity as a local control.

### Added

- Choose the language for the next call in Voice & audio, or enter your own language tag. Personalization lists the active rule and skill files with their load status.
- Session reports break down the time from the call click to the ready tone, including provider startup, WebRTC signaling, and the selected network path when the browser reports it.
- Say “later” to defer a back-channel question or notice. Ask what is still open to hear deferred items.
- Choose the GPT-Live reasoning model and effort in Models settings or beside the message field. The choice is saved for the profile, and an active call reports whether OpenAI applied the update.
- `GET /v1/settings/secrets` lists key references and whether they are set, without values.
- `GET /v1/settings/effective` reports the profile name.

### Fixed

- Voice calls list callable tools separately from skills and agent definitions. When the call offers file reads, the model can use a skill by reading its instructions through its tools or delegation.
- `ovh doctor` shows source discovery warnings. Agent frontmatter syntax errors report the file, line and column without printing the source or blocking other agent definitions.
- WebRTC can establish its connection while the server attaches the provider control channel. The microphone stays muted until the provider is ready, and a peer that takes more than ten seconds to connect after the answer enters recovery.
- The call page starts loading the configured voice detector before the call. The browser loads call sounds in parallel, and the server serves compressed detector assets to browsers that support them.
- Local speech detection ducks voice playback while it waits for a provider user transcript. Brief false alarms let the same response continue. Sustained speech can still interrupt without a transcript, and WebRTC reports count discarded output.
- GPT-Live answers a typed question as a new request during a call. Ongoing speech no longer causes a false delivery failure.
- The silent state brief carries back-channel references without the quotes. A question or notice interrupted by the caller speaking is offered once more at the next pause.
- Conversation history joins streamed fragments of each voice contribution, including in saved calls. The sidebar and conversation title use the complete opening contribution.
- `ovh report` without a session ID uses the latest session in the configured home when the current folder has no sessions.
- Switching between Models and Voice & audio during a save preserves both changes.
- Settings return to the right page after sign-in, and Back to app works after opening a direct link.
- Resizing keeps the default Models view and preserves focus on controls that stay visible.

## v0.3.0

Sign in to OAuth-protected MCP servers from the terminal, and calls start even with long rule files.

### Added

- Use `ovh mcp list`, `ovh mcp login` and `ovh mcp logout` to manage MCP sign-in locally. A running service picks up grant changes on its next MCP request.

### Changed

- All server-rendered pages (sign-in, sign-out, account, sign-in errors, OAuth client consent and Keys) match the app, follow the system light or dark setting and fit phones. They load no external resources and run no script.
- Times on these pages are shown as readable UTC dates.

### Fixed

- Fixed GPT-Live rejecting call start with HTTP 400 `Instructions must not exceed 16384 tokens` when linked rule files were large. Overflow uses trusted appends or paged references. `ovh doctor` identifies affected sources.

## v0.2.0

Agents can now tell whether you are on a call and speak to you only then.

### Added

- `GET /v1/voice/status` and the MCP tool `voice_status` report whether a call is running (`active`, `state`, `since`), without conversation content.
- `notify` and `ask` accept `only_if_active`. Without a running call they are rejected with HTTP 409 `voice_inactive` and nothing is stored. Accepted messages that were not spoken before the call ends become `expired`.
- `ovh --version` prints the build version.

### Fixed

- Voice adapters receive back-channel messages and their handling instructions also with conversation summaries disabled.
- Messages that were not spoken in an earlier call are no longer replayed to the voice model as context.

### Project

- Releases are published from version tags with curated notes, verified archives, build provenance and a tested Homebrew formula.
- Contributing: the pre-push hook is optional, GitHub Actions runs the required checks on Linux and macOS, and security reports go through GitHub private vulnerability reporting.
- The README shows the app on desktop and phone.

## v0.1.0

First public release of Open Voice Harness (OVH): a vendor-neutral, local-first voice harness. Talk with your computer in full duplex and manage coding agents by voice.

### Highlights

- Live voice with OpenAI GPT-Live or Google Gemini Live, over WebRTC or WebSocket.
- Coding agents through the Agent Client Protocol: Claude Code, Codex and Pi, plus a built-in task loop with the model of your choice.
- An MCP server and REST API: agents can notify you, ask you a question and read your spoken answer.
- Approvals and a local effect gate for tools, with a journal of what ran.
- Guided first-run setup in the browser.
- Diagnostics: `ovh report` and `ovh report --bundle` export a session without keys.

### Install

```sh
curl -LsSf https://github.com/oborchers/open-voice-harness/releases/latest/download/ovh-installer.sh | sh
```

Or with Homebrew: `brew install oborchers/tap/ovh`. Then run `ovh`.

Archives for macOS (Apple Silicon, Intel) and Linux (x64, arm64) come with SHA-256 files and build provenance. Verify with `gh attestation verify`, see [docs/distribution.md](https://github.com/oborchers/open-voice-harness/blob/v0.1.0/docs/distribution.md).

This is an early release. Please report problems through GitHub Issues.
