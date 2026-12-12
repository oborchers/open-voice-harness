# Experimental client delegation

Set `profile.live.delegation = "client"` to run the Dispatcher in OVH through
its model-provider port. GPT-Live sends a delegation ID and a media offset,
not an instruction. OVH forms a candidate from user transcripts before the
Dispatcher selects a tool. Responses delegation remains the default.

See [the example profile](../examples/client-dispatcher/profile.toml).
`live.dispatcher` uses the same adapter, model, base URL and credential
references as built-in agents. It supports Anthropic, OpenAI and compatible
endpoints, including local endpoints without a key. The example uses DeepSeek
Flash with thinking explicitly disabled. No OpenAI text Dispatcher is required.
The audio model still needs its own Live credential.

The mode is fixed when the voice session connects. Start a new session after
changing it. The former reserved `profile.delegation` field remains
`responses`; use `profile.live.delegation` to activate this experiment.

## Request formation

OVH waits for 600 ms without a relevant new user fragment. Missing transcript
or an unfinished correction waits up to five seconds, then asks the user to
state the complete request. Assistant speech alone cannot authorize a short
confirmation. An explicit user request such as “read Alpha after my
confirmation” opens a pending order. A subsequent “yes” can confirm it. Pending confirmation expires after
`live.confirmationTimeoutSeconds` (default 60 seconds). Any other user order
clears it, so a later independent “ok” cannot revive an earlier request.

Separate complete requests in separate transcript fragments retain their
media anchors. Each delegation selects the oldest unreserved order. OVH
reserves it before a terminal tool call. A different delegation ID cannot
repeat the same order. Agent catalog lookup can continue into agent submission
within the same order. Invalid arguments, multiple calls, unknown tools and
ambiguous decisions ask for clarification. Missing tool results expire after
`idle.continuationTimeoutSeconds` (default 30 seconds), release the queue and
ask for clarification. Late results do not resume the expired order. New user text invalidates an
in-flight model decision before any tool executes.

Quiet time does not prove that the provider has delivered every transcript
fragment. A correction arriving after execution can still be too late. Orders
spoken as several sentences in a single fragment and confirmations outside
the supported English/German forms can require clarification. This mode is
experimental, not a general intent or exactly-once guarantee. A fresh provider
session does not restore its in-memory formation ledger.

## Read-only boundary

The Dispatcher can use `read`, `glob`, `grep`, local `web_fetch` and local
`web_search`, plus agent list, tasks, status and result tools. Provider-hosted
search is disabled. Choose a local search backend if search is needed.
`agent_submit` accepts only built-in agents. Their visible catalog and their
actual effect-gate allowlist are restricted to the same known read tools.

`write`, `edit`, `bash`, dynamic MCP tools, steering, cancellation and answers
to external requests are unavailable. ACP and external MCP agents cannot be
submitted in this experiment because OVH cannot enforce their internal
read-only behavior. Extending this boundary requires a follow-up ticket and
measurements. Merely asking an external agent to avoid writes is insufficient.

Allowed calls use the existing tool dispatcher, effect gate, hooks, durable
call journal and agent service. Agent results use the existing back channel.
Client tool results and progress preserve the provider's delegation ID.
The defaults for clarification and progress are profile strings
`client_clarify` and `client_progress`; override them for the spoken language.
