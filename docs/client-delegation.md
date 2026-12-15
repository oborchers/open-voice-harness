# Client delegation

Set `profile.live.adapters.gpt-live.delegation = "client"` to run the
Dispatcher in Open Voice Harness. The dispatcher takes user text from the
transcript and typed input. GPT-Live supplies the delegation ID and the
position in the call.

See [the example profile](../examples/client-dispatcher/profile.toml).
`profile.dispatcher` uses the same adapter, model, base URL and credential
settings as built-in agents. It supports Anthropic, OpenAI and compatible
endpoints, including local endpoints without a key. GPT-Live uses its own
credential for audio.

Client delegation always requires an explicit `profile.dispatcher`. It also
uses that dispatcher for separate typed replies. With Responses delegation and
no dispatcher configured, GPT-Live instead uses its own Responses model and
credential for separate text inference. This fallback does not handle client
delegation.

## Request formation

OVH uses a 600 ms quiet interval to form spoken requests. If a transcript
fragment or correction is still needed, it waits for the next event. The
provider does not mark the end of a transcript turn. A correction can arrive
after a tool has already started. Typed input has its own complete text and
does not require a speech pause. It enters request formation only when the
provider delegates it. A direct answer retires the typed request.

A request such as “read Alpha after my confirmation” opens a pending order.
A subsequent “yes” can confirm it. A different user order clears it. Set
`confirmationTimeoutSeconds` in the adapter profile to make a pending order
expire. Omit it or set it to zero to leave expiry off.

Each delegation reserves the oldest eligible order. The dispatcher can run
several rounds of tools. Consecutive read calls may overlap. Writes and
unknown effects run in the requested order. The next round receives all
previous results in call order. The dispatcher returns the result to GPT-Live
on the same delegation. A fresh provider session has a new delegation ledger.

Set `profile.idle.continuationTimeoutSeconds` to expire a tool round. The
deadline is off by default. OVH propagates cancellation to each outstanding
call. A result arriving after the deadline cannot restart the round.

## Tool authorization

The dispatcher receives tools enabled by the profile. Reads use the shared
catalog's `read` effect class. To expose a tool with any other effect, name it
in `profile.tools.enabled`. Use `clientReadOnly = true` in the adapter profile
to offer reads only. To submit an agent order through Client delegation, enable
`agent_submit` in `profile.tools.enabled` and name the target agent in
`profile.agent_jobs.agents`. The usual tool hooks still apply.

Every local call passes through the tool gate, argument validation and the
durable tool journal. The progress and clarification text comes from the
`client_progress` and `client_clarify` profile strings. Use
[local web search](web-search.md) in Client delegation.

For local ACP work, the same submission grant covers `agent_working_folder`.
The dispatcher sends the resolved destination as spoken context before the
separate submission round. For an ambiguous name it sends the candidate paths
and waits for the caller to identify a folder by its path or a distinguishing
path segment. It carries the pending order only into a matching reply. The
profile strings `agent_folder_preview` and `agent_folder_choices` supply
the wording.
