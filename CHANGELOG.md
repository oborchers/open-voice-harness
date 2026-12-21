# Changelog

## Unreleased

### Maintenance: 400 executable lines is now a hard limit for production files

Three large server files are split by responsibility into sibling files (`bootstrap/tools.ts`, `bootstrap/remote-mcp-tasks.ts`, `ingress/typed-conversation.ts`). Behavior is unchanged. ESLint `max-lines` now fails above 400 instead of 600, and the 400-line warning step is gone.

### Behavior change: a notice during a live call is announced by itself

A standalone spoken notice (`notify` without a task) that reaches a conversation while its call is live is now announced at the next pause with its sender. Before, the voice model accepted it but spoke it only after the caller asked (`message_resume`). The announcement never interrupts speech, speaks each notice once per call and skips a notice that was replaced, withdrawn or expired. Without a live call nothing is announced and no model request starts. A notice for another conversation leaves a running call alone. Standalone questions are unchanged: they are offered on request and keep their binding to the exact question. The documents `docs/backchannel.md` and `docs/runtime-contract.md` and the Standalone messages and Delivery rules in `AGENTS.md` describe the new contract. There is no setting to turn it off.

### Breaking changes: three identities replace the call counters

Late signals are told apart by three identities only: the call ID, the provider connection (`providerGen`) and the playback epoch. The delivery, message and next-call counters are removed without a deprecation period (maintainer decision, 21 Dec 2026).

- A claim without a valid resume token starts a new call with a new call ID. A valid resume keeps it. Before this change an older audio client that omitted the new-start flag stayed in the same call for the "spoken in this call" mark. It now starts a new call and may hear an interrupted item again when it asks.
- A message and a request record the call they belong to (`callId`). A message received after hangup or connection loss also carries `betweenCalls`. It may enter the resumed call or the one call that follows. `deliveryCallGen`, `nextCallGen`, `deliveryGen`, `callGen` and the voice state's message generation are gone.
- A delivery attempt records `callId`, `providerGen` and `playbackEpoch`. `callGen` and `clientGen` are gone from `AttemptData` in the OpenAPI schema and the runtime contract.
- Resuming deferred items no longer rewrites older attempts with `beforeResume`. The message names the last earlier attempt in `resumedAfter`. Earlier attempts no longer count, and their late receipts change nothing.
- State database version 21 converts stored messages, requests, attempts and voice state. The usual upgrade backup of the database runs before it. Stored data that no known call matches counts as stale and is never delivered.

### Breaking changes: two voice model tools replace nine

The voice model now sees two tools for answering and reading state. The old tools are removed without an alias and without a transition period.

- `answer(id, text, option_id, scope, decline, content_json)` replaces `request_answer`, `ask_answer`, `inbox_answer` and `agent_steer`. The prefix of `id` names the target: `req_` answers an agent question, permission or confirmation (an approval stays its own decision with `option_id` and `scope`), `msg_` answers a back-channel or inbox question, `task_` sends one follow-up to a running task. The field `answer_ref` of `inbox_answer` is gone: reading the question with `status` selects it.
- `status(id, view, offset, topic, cursor)` replaces `agent_tasks`, `agent_status`, `agent_result`, `mcp_tasks`, `mcp_result` and `inbox_read`. Without `id` it lists open tasks, open MCP tasks, open questions and unread items. With `id` it returns the full state and the result text in pages. `view` selects `unread`, `history`, `notices`, `notice_history` or `acp`.
- `agent_submit`, `agent_cancel`, `agent_list` and the built-in agents are unchanged. The external MCP tools `agent_status` and `agent_result` for submitting clients are unchanged.
- A profile with an explicit `profile.tools.enabled` list must name `answer` and `status` instead of the old names. The tool list that Settings saved (`unlock.toml` and the saved working folder settings) is rewritten once on the next start. A profile file that you wrote by hand is not rewritten, change it yourself.
- The settings API replaces the permission keys `mcp_result` and `mcp_tasks` with `status`, in the grant request and in the MCP permission state. There is no alias.
- `conversation_updates` no longer returns `answerTool`. Every question is answered with `answer`.
- A text conversation may use `answer` only for a follow-up to a task. Questions and approvals still need the voice call.

Message delivery now has three stages instead of a chain of proofs: handed off to the model, accepted by the model, interrupted. Playback evidence no longer steers delivery.

- The model's acceptance is the one delivery signal. A provider that acknowledges the append (GPT-Live) accepts on that acknowledgement. A provider without acknowledgements (Gemini) accepts when the adapter sends the context. The inbox marks an entry read at the same moment.
- A spoken item is done when its output ends after the model accepted it. A user interruption that speech confirms still gives the item one new attempt. A manual stop still ends automatic delivery.
- A `spoken` mark on the attempt, "spoken in this call", blocks a repeat in the same call: when the output ended or the connection was lost before the model accepted it, and while a speech interruption is unconfirmed. A later call can offer such an item again.
- An item that the model accepted is not offered again, also in later calls. Before this change an accepted item that had no playback proof stayed open and came back in the next call.
- Stored deliveries map onto the new states by a migration: `heard` and `context_accepted` become `accepted`, `uncertain` becomes `accepted` when the model had accepted the attempt and otherwise `queued` (attempt `interrupted` with the `spoken` mark).

Per-sender rights for messages are gone. A valid bearer credential is the whole permission to send `notify` and `ask` without a task.

**Breaking change:** the standalone message grants (`ovh message-access preview|grant|revoke|mode`), the previous-routing allowances and the policy mode are removed without a deprecation period (maintainer decision, 21 Dec 2026). State database version 20 drops their tables. A message without a task reaches the conversation named by `conversation_id`, else the conversation the sender uniquely owns through open work, else the selected conversation. A sender with open work in several conversations must send `conversation_id` or `task_id`. The incoming webhook reaches the selected conversation instead of a granted one. Unauthenticated requests still return HTTP 401; requests that returned HTTP 403 for a missing grant now succeed. The built-in agents (`agent_submit`, ACP) are unchanged.

### Breaking changes

Removed without a deprecation period (maintainer decision, 21 Dec 2026).

- Message states `heard`, `context_accepted` and `uncertain` are gone. A message is `queued`, `accepted`, `answered`, `superseded`, `withdrawn` or `expired`. Attempt states are `pending`, `accepted` and `interrupted`.
- The delivery receipt outcomes `transportAccepted`, `modelRead`, `attributed`, `played` and `uncertain` are gone, together with the fields `evidence` and `progress`. The outcomes are `accepted`, `ended` and `interrupted`.
- The schema `DeliveryEvidence`, the Live event `deliveryEvidence` and the attempt fields `evidence`, `progress` and `transportAccepted` are removed.
- Inbox items report `delivery` as `queued`, `handed_off` or `accepted`. The field `modelHandoff` is removed.
- Playback receipts no longer reach delivery attempts. The transcript field `hearing` keeps its values.
- Speech that follows a handoff no longer marks an inbox entry read. Only the model's acceptance does.

**Breaking change:** a task receipt now carries its spoken acknowledgement in `_meta.announcement`. Open Voice Harness no longer reads `_meta.ansage`, and there is no transition period. A server that set `ansage` must set `announcement`. See [MCP clients](docs/mcp-clients.md#announce-a-task-receipt).

- The default session instructions and the agent tool descriptions no longer name specific tools or sessions. The tool list in the web interface labels a forwarding tool by its display name or its tool name instead of a built-in label.

A result from a task that you started in the running call now reaches the voice model at once, and a silent model can no longer hold back every later message.

- The model does not have to poll for a status. When a task such as `ask_chief` finishes, its full text enters the model's context straight away as a tool result. The model speaks it at the next fitting moment without being asked.
- The result takes one path into the call. The announcement now carries only a short hint that a reply has arrived, not the text a second time, while the silent context holds the result. Without that context, after hangup, and for tasks from earlier calls, it speaks the full text as before.
- `mcp_tasks` with a call ID now also returns the result text, cut at a limit with a pointer to the rest. It is the fallback when the text is not in the context.
- A message that the provider accepted but that never got any playback evidence ended as pending for the rest of the call and blocked all later messages. Now a message holds the queue from its handoff until the model has begun its answer and a pause follows. The pause ends it as uncertain and the queue moves on, with no fixed deadline.
- Results after hangup or from another conversation behave as before.

### Breaking changes

- The fixed 20-second deadline for a handed-off message without playback evidence is gone, with no replacement setting. The message holds the queue until the model's answer has run and a pause follows. A rejected provider command, or a response that fails or is cancelled, ends it at once. A model that stays silent without an error is freed by the user's next speech, hangup or a closed connection.
- While the silent context holds a task result, the announcement no longer repeats the text. A client that reads the announcement text of such a result sees a short hint. The full text is in the tool result, `mcp_tasks` and the transcript.

Open Voice Harness no longer checks the user's words behind a spoken approval. The receiving side reads back the artifact, its version and its target. All of the following is removed without a deprecation period (maintainer decision, 21 Dec 2026). It goes before the deprecation rule in `AGENTS.md`.

- The server option `transcript_proof` is removed from `mcp.toml`. A file that still sets it is invalid, and Open Voice Harness skips the whole file with a diagnostic. Delete the option from every server table before you update.
- Tool calls to MCP servers no longer carry `params._meta["ovh/userTranscript"]`. The field `userTranscript` is gone from stored tool call records, and a migration deletes it from existing records.
- `GET /v1/sessions/{sessionId}/transcript` is removed and answers 404, together with its `UserTranscriptProof`, `TranscriptVerification` and related schemas.
- The token grant `transcript:verify` is removed. The field `transcriptVerify` and the action `set-transcript-verify` in `POST /v1/settings/coding-agents` are no longer valid, and a migration drops the stored grant.
- The commands `ovh token transcript-verify` and `ovh token create --transcript-verify` are removed.

### Changed

- Answering an inbox question by voice reads the caller's words after the question was opened. It no longer needs a proof window.

### Fixed

- A rejected MCP call now says why. The message names the unknown, missing or wrongly typed field and lists the allowed field names, so the model can correct a misspelled name. It never contains argument values. The call still fails with delivery `not_sent`.

Four audit findings (DR-1796) are fixed:

- Progress of a finished task no longer reads as current in other conversations. The cross-conversation notice view marks it `superseded`, as the originating conversation already did, and notice items now carry their `taskId`.
- A conversation can select any text model on a connection that offers model choices. The local model list only recommends models in the menu. Before this change a model the list did not know, such as `gpt-5.1`, was rejected for one conversation although the profile could use it.
- Settings decide whether a tool is a reading tool from its declared effect, like the tool catalog of a call, instead of a hand-passed flag.
- An automatic title no longer depends on a list of greetings. The title model decides, and an empty answer is a confirmed "no topic yet" that leaves the single attempt open for the next exchange. An unknown outcome still consumes it. An answer that ends while an attempt is open is tried after an empty result. A finished title answer is kept when the provider reports no token counts.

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
