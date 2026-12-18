# Changelog

## Unreleased

### Changed

- A conversation without a call now offers one way to start a call: the phone key at the right end of the message field. The large **Resume conversation** button above the field is gone. The start page loses its permanent status line ("Ready to start", "Conversation in progress", "Connecting") under **Start conversation**; notices and the call bar still report real problems and the connecting state. The resume after a reload, with its time left, is unchanged.
- The call bar keeps every key in place. **Interrupt** is always there, where **More** was, and is inactive while nothing plays. The status line is gone: the call time sits in the header next to the sidebar button ("Connecting…" while the call connects), and a note appears only for a warning, a muted microphone or a call on another device.
- **More** moves to the header. On a phone it opens Inbox (with the unread count), Tasks, Files and Usage; on a desktop each has its own icon. Each area is the same component: a head with Back (phone) or Close, a title and at most one action. On a phone an area is a full page.
- The file list leaves the conversation. **Files** is its own area, and **Usage** (the call cost) replaces the popover on the call bar and the head menu.
- The light and dark theme moves from the header to **Settings > Device**, with the choice "Same as device".
- Recovery after a lost MCP task receipt now requires an integration guarantee in `idempotency_keys`, mapping each eligible tool to its key argument. `ask_session` and `ask_chief` no longer qualify by name. Without an entry, an ambiguous outcome stays unknown and the call is not repeated. Discovery reports missing tools and key arguments in the diagnostic log and `mcp_list` warnings.

- Inbox entries become read at the revision the voice or text model accepts or retrieves through a tool, regardless of speaker settings or playback.
- The inbox splits into **New** and **Read**, with the categories beneath and a count on each. The server filters before it pages (`readState=unread|read` on `GET /v1/inbox`), so a page is never empty while later pages match. `GET /v1/inbox/status` adds `counts` per category, and each number equals the fully loaded list. An entry you mark while it is open stays until you fold it. Earlier entries show as "Earlier item" in Read, and the conversation appears once per entry with its references under Details. A late change from a second device can still overwrite a newer one, as before.

- `inbox_read` recap now lists only unread outcomes and open questions, newest first, independent of call-end times. Retrieving a preview marks that revision read, including entries marked unread manually. `total` reports the unread count; continue with `nextCursor` as `cursor` until null. The separate `olderUnread` block is gone. Use `history` for already-read entries and offset paging; recap list offsets are ignored. Exact details still use bounded text offsets.

### Deprecated

- `inbox_read.older_before` remains accepted as an alias for `cursor.resultsBefore`. Use `cursor` instead. Earliest removal: 2027-01-18 (UTC), after publishing this deprecation.

### Added

- Long conversations open at their end. The browser reads the newest 50 entries first and loads older ones as you scroll up, without moving what you are reading. A search result or inbox link loads the entries around its place, with a button to load newer ones. The opening read now runs once, not twice: a conversation with 2,237 entries no longer costs 46 requests and 1.4 MB, and a long visible history no longer blocks the page while it renders. Export, downloads and the file list still read the whole conversation. `GET /v1/conversations/{id}` accepts `latest=true`, `before` and `around` and returns `previousCursor` while older entries exist. The existing `cursor` pages are unchanged, and there is no database change.
- **Full screen call.** During a call, the button **Full screen call** in the header, next to **More**, opens a page made for use in a car: the status and the call time at the top, and the four keys of the call bar (Mute, Sound, Interrupt, End) as a large two by two block at the bottom. **Back to conversation** returns to the history without hanging up. Switching never opens a new connection, the keys keep their order, and landscape puts the keys beside the status. No server or database change.
- A round arrow button appears at the lower right of the conversation while you have scrolled up and the newest entry is out of view. One tap jumps to the end, and the button disappears there. It sits above the input row and the call bar, so it covers neither with the keyboard open. New entries still never scroll the view while you read above. No server or database change.
- Unsent text now comes back after you reload the tab. Each conversation keeps its own draft in the tab's session storage, and an answer to an agent's question keeps its own. The text only returns into the field and is never sent by itself. A draft is removed only after the server accepted the message. If the page went away while a message was on its way, the text returns with a note that the message may already have been sent. Files are not stored: the field names them so you can attach them again. Nothing is shared between tabs or devices, and no server or database change.
- The input row of the start page and of a conversation without a call has a model icon beside the phone key. Its menu has a **Call** area with the model and thinking level of the next call, and a **Text** area for typed replies. A change in **Call** is saved for the voice connection and applies to every new call until you change it, not only to this conversation. Starting stays one tap on the phone key. The icon is inactive while a call connects, and **Call** shows no thinking level when the connection offers no reasoning settings. No database change.
- **Database migration 17 (additive).** You can now choose a reasoning effort for typed replies per conversation, under **Messages** in the model menu. It appears only when the chosen text model supports an effort on this connection. The choice survives a reload and applies to the next typed reply. **Use default** leaves the provider field unset. Calls keep their own settings. `PUT /v1/conversations/{id}/text-model` accepts `reasoningEffort`, and `model` is now optional there. Changing the model clears a saved effort the new model cannot use. The upgrade adds the table `conversation_text_efforts` and rewrites no data.
- The sound key in the call dock now turns the speaker output off and on without changing the microphone. While the sound is off, spoken answers remain unconfirmed in the transcript. The dock names **Sound off** next to **Microphone muted**, and **Resume audio** is its own key. The sound is on at the start of every call.
- Opt in per MCP server with `diagnostic_context = true` to send a W3C `traceparent`, the original call ID and the public `conv_` ID of the owning conversation in `params._meta` of `tools/call`, `tasks/get` and `tasks/cancel`. The other side can then attribute its own observation to the same action and you can see which side holds the last evidence. It is off by default and changes nothing about approval, arguments or duplicate detection.

- With `diagnostic_context = true`, a `tools/call` to that server, such as ask_session or ask_chief, also carries references to the attachments the user sent since the model's last answer (at most 10, newest kept) in `params._meta`: ID, name, media type, size and absolute file path. No file content. The receiving session can open a forwarded screenshot after the call instead of searching the attachment folder.

### Fixed

- iPhone calls keep remote speech on the RTC audio element so Safari can use that playback for echo cancellation. The Web Audio meter stays silent. On iOS, speech suspicion no longer partially lowers the output volume. Sound off and confirmed or manual interruptions still mute playback, and browsers with writable element volume keep their existing ducking behavior.

- Pulling down during a call no longer refreshes the page. After a reload on iPhone or iPad, the dock shows **Resume** and the time left. When that time runs out, the conversation stays open with its normal call button.

- The documentation on updates and data recovery no longer contradicts itself. A new guide, [restore old data after an update](docs/restore-after-update.md), explains what the automatic database backup covers, how to return to an older version, and that attachment files and settings are stored separately. `ovh update` and **Settings > Updates** always name it.
- Reloading the tab of a running call no longer ends it. The page signals that it is unloading, keeps its resume token in the tab's session storage and takes the same call back after the reload, with the same call ID and conversation. The relayed transport keeps its provider session; a direct WebRTC peer is replaced once, as after any client replacement. Closing the tab ends the call after `recovery.leaveSeconds` (default 20; 0 ends it at once). Hangup still ends it immediately.
- When ask_session or ask_chief fails, the voice and text model now names the failure and waits. It offers a retry only for a confirmed failure. After an unknown outcome it says the request may have arrived and does not send it again. It no longer starts a local agent with the same name, such as codex for the session ovh-codex, or searches on its own as a silent replacement. agent_list marks its entries as local agents (kind local_agent) and the model says so when it switches after the user agrees.
- Local reports show MCP connection loss and recovery per server, including idle session expiry. Correlate dispatch evidence with its tool call without recording payloads or secrets. A blocked or uncertain MCP action makes the report fail even when audio is healthy. Individual errors from other tools remain visible without changing the existing repeated-failure rule.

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
