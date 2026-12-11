# Provider context and conversation compaction

Checked against public primary sources on 2026-12-11. No paid probe was run.

## GPT-Live primary protocol

The [Live conversation guide](https://developers.openai.com/api/docs/guides/live-conversations#manage-longer-conversations)
documents a default 128,000-token context window including instructions, text and
audio. Above 90 percent usage, background summarization prepares a replacement
voice engine inside the same session. The replacement receives the original
instructions and up to 8,192 tokens of conversation history, favoring recent
messages and using an older summary when available. Older details may be omitted.
Applications should retain important facts and task state themselves.

The [primary WebSocket reference](https://developers.openai.com/api/reference/resources/live/primary-websocket)
documents optional `context_window.usage_ratio` in `session.usage.updated`.
It describes the latest measured active input, may lag between audio frames and
can decrease after internal compaction. A decrease is evidence of context
reduction, not a confirmed engine-switch event. Backend Responses usage is a
separate nested measurement.

The public primary protocol does not document `truncation`, `retention_ratio`,
a configurable compaction threshold or a context-overflow-specific error code.
Its documented `session.closed` reasons include `close_requested`, `expired`,
`content`, `remote_hangup` and `connection_lost`. OVH does not infer a new close
reason or send Realtime-only options in a Live `session.start` payload.

## Realtime is a different protocol

The [Realtime API announcement](https://developers.openai.com/blog/realtime-api)
documents default oldest-first automatic truncation. Setting
`truncation: "disabled"` makes an oversized context produce an error instead.
A `retention_ratio` policy can remove a larger fraction at once to reduce repeated
prompt-cache invalidation. The usable window depends on the selected model and
its output allowance. These settings are not evidence of Primary Live support.

The [Realtime server-event reference](https://developers.openai.com/api/reference/resources/realtime/server-events)
documents generic `error` events with an optional error code and failed responses
in `response.done`. It does not establish one stable overflow-specific code for
OVH's GPT-Live protocol. Realtime per-response token usage is billing evidence,
not a cumulative conversation occupancy counter.

## Responses and Live delegation

Standalone [Responses create](https://developers.openai.com/api/reference/resources/responses/methods/create)
defaults to disabled truncation and returns HTTP 400 for oversized input.
Automatic truncation discards older conversation items. `conversation` and
`previous_response_id` are alternative state mechanisms. The
[conversation-state guide](https://developers.openai.com/api/docs/guides/conversation-state)
explains the client's role in chaining state.

The [Responses compaction guide](https://developers.openai.com/api/docs/guides/compaction)
documents explicit compaction and server-managed `context_management` with
`compact_threshold`. Compaction produces an opaque encrypted item. This is not
the prose compaction that OVH stores.

[Native Live delegation](https://developers.openai.com/api/docs/guides/live-delegation)
uses a subset of Responses. Live supplies its context, and its `response.create`
is a continuation command, not the standalone Responses request body. The
[Live create reference](https://developers.openai.com/api/reference/resources/live/methods/create)
does not expose standalone conversation chaining, truncation or compaction
controls in `delegation.responses`. OVH does not separately measure or promise
how the provider manages that backend context. OVH's separate summarizer request
uses standalone Responses without tools or shared delegation state.

## Public compaction patterns

[Claude Code's context documentation](https://code.claude.com/docs/en/how-claude-code-works#when-context-fills-up)
describes automatic summarization that preserves requests and important code
snippets, with possible loss of early details. It allows focus instructions and
manual compaction.

The public [Codex compaction prompt](https://github.com/openai/codex/blob/main/codex-rs/prompts/templates/compact/prompt.md)
asks for progress and decisions, constraints and preferences, outstanding steps,
and critical data and references. These patterns support retaining pending user
work and exact facts. They do not mandate chronological prose, the heading
`Wichtig` or a 6,000-character limit. Those are OVH's application choices.

OVH compacts into chronological conversation prose ending at the current
situation, followed by short important prose for open requests, ongoing tasks,
exact names and numbers. A configurable combined limit replaces the previous
five short lists. Before a possible provider compaction, one silent bridge puts
critical details and a recent situation excerpt near the conversation tail.
