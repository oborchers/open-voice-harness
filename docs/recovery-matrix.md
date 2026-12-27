# Recovery matrix

DR-1128 (PR 7a: Wiederherstellungstests über alle Bausteine des Open Voice Harness ergänzen)
adds process-crash evidence to the existing reconnect suites. Run all rows with
`bun run check`, or just the integration cases with `bun run test:integration`.
No paid provider, real identity account or external service is required.

A crash means SIGKILL of a separate Bun process after an acknowledged checkpoint,
followed by normal bootstrap against the same SQLite file. The child never runs
`runtime.close()` before that crash. File-backed counters live outside SQLite,
so a second tool effect or backend answer cannot hide behind restored records.
A lost outcome stays `unknown` or `uncertain`. That preserves the obligation to
reconcile it, rather than claiming that an uncertain remote effect did not happen.

## Seam × interruption

Each cell names its assertion and links its suite. Existing cases remain in
place instead of being copied. Provider loss includes the voice provider and,
where relevant, the outbound MCP server or agent backend.

| Seam                             | Server crash and SQLite reopen                                                                                                                                                                                                                                                                                                                                                                           | Client disconnect                                                                                                                                                                                                                                                                                                                                               | Provider disconnect                                                                                                                                                                                                                                                                                                                                                                                                              | Context pressure and state refresh                                                                                                                                                                                                                                                                                |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tool dispatcher and call journal | [Process cases](../tests/integration/recovery-process.test.ts), `SIGKILL at pending tool effect` and `SIGKILL at complete tool effect`: same call ID, one external effect, pending becomes unknown, completed result survives, fresh work still runs. Committed event prefix survives.                                                                                                                   | [Process cases](../tests/integration/recovery-process.test.ts), `client loss with an active tool`: grace keeps the provider and running call, resumed client gets one result.                                                                                                                                                                                   | [Process cases](../tests/integration/recovery-process.test.ts), `provider loss with an active tool`: renewal increases generation, old function events and late results cannot dispatch or submit. [Dispatcher cases](../tests/integration/tool-dispatcher.test.ts) retain the regression for a late old call disrupting new work.                                                                                               | [Process cases](../tests/integration/recovery-process.test.ts), `context pressure refreshes active calls`: refresh includes the unresolved call without executing it or replacing the provider.                                                                                                                   |
| Agent runs and backend questions | [Process cases](../tests/integration/recovery-process.test.ts), `SIGKILL with an unanswered agent request` and `SIGKILL after agent submission and answer forwarding`: one task/submission, unknown running state, orphaned question expires, committed answer remains resolved and is not forwarded twice. `SIGKILL after agent completion` retains the completed output and one announcement identity. | [Process cases](../tests/integration/recovery-process.test.ts), `client loss with an active tool`: agent task and pending question remain identical, repeated submission keeps its ID and effect count.                                                                                                                                                         | [Process cases](../tests/integration/recovery-process.test.ts), `provider loss with an active tool`: voice renewal preserves agent work. [Agent process cases](../tests/integration/agent-process.test.ts), `a child crash during work is unknown and never completed`, exercise actual backend exit.                                                                                                                            | [Process cases](../tests/integration/recovery-process.test.ts), `context pressure refreshes active calls`: task and backend question appear in refreshed state, with no second submission or answer.                                                                                                              |
| Back-channel notify              | [Process cases](../tests/integration/recovery-process.test.ts), `SIGKILL closes handed-off delivery`: a pending attempt that the model accepted becomes accepted, one that it never accepted is interrupted with the `spoken` mark, retry keeps message identity. An accepted attempt survives another crash and is not redelivered.                                                                     | [Message relay cases](../tests/unit/message-relay.test.ts), `clear and disconnect grace expiration requeue in-flight deliveries; stale evidence is fenced`, use a controlled clock to cover grace expiry without wall-clock sleeps.                                                                                                                             | [Message relay cases](../tests/unit/message-relay.test.ts), `injection failure is visible and does not lose the message or create a delivery loop`, and `GPT-Live-shaped receipts and append acks accept the item once and never repeat it`, prove honest interrupted delivery. [Idle socket cases](../tests/integration/audio.test.ts), `agent completion wakes a closed provider`, cover delivery through a reopened provider. | [Process cases](../tests/integration/recovery-process.test.ts), `context pressure refreshes active calls`: queued notify appears in state without delivery or an answer.                                                                                                                                          |
| Back-channel ask                 | [Process cases](../tests/integration/recovery-process.test.ts), `SIGKILL closes handed-off delivery`: restored pending input keeps its message/request IDs, accepts one answer, and retains that answer after another crash and changed retry.                                                                                                                                                           | [Message API cases](../tests/integration/messages.test.ts), `REST operations share durable IDs after real process-state restart; the spoken answer reaches a waiting call`, retain the disconnected waiter and shared REST identity coverage. [Process cases](../tests/integration/recovery-process.test.ts) preserve the pending ask across voice-client loss. | [Process cases](../tests/integration/recovery-process.test.ts), `provider loss with an active tool`: question remains open while the provider renews, with no automatic answer.                                                                                                                                                                                                                                                  | [Process cases](../tests/integration/recovery-process.test.ts), `context pressure refreshes active calls`: ask and pending request remain unchanged.                                                                                                                                                              |
| MCP Tasks server                 | [Process cases](../tests/integration/recovery-process.test.ts), `SIGKILL closes handed-off delivery`: repeated tools/call returns the original task ID; tasks/get changes from working to completed with the same stored answer across two crashes.                                                                                                                                                      | [MCP server cases](../tests/integration/mcp-server.test.ts), `native Tasks ask survives disconnect and restart`, cancel the first response before learning its handle. Retry returns the stored handle and result.                                                                                                                                              | [Process cases](../tests/integration/recovery-process.test.ts), `provider loss with an active tool`: tasks/get stays working during voice renewal. [MCP server cases](../tests/integration/mcp-server.test.ts) cover polling independently of notification subscriptions.                                                                                                                                                        | [Process cases](../tests/integration/recovery-process.test.ts), `context pressure refreshes active calls`: task stays working, original application handle survives, no answer is synthesized.                                                                                                                    |
| Outbound MCP client              | [Process cases](../tests/integration/recovery-process.test.ts), `SIGKILL during outbound MCP effect`: remote peer sees one effect, the journal restores unknown without reconnecting/repeating it, a fresh explicit call works. [OAuth cases](../tests/integration/mcp-oauth.test.ts) retain grant restoration.                                                                                          | [Dispatcher cases](../tests/integration/tool-dispatcher.test.ts), `client-only loss retains provider and lets one pending effect finish during grace`, cover the shared execution path. [MCP cases](../tests/integration/mcp.test.ts) retain stdio and HTTP routing coverage.                                                                                   | [Process cases](../tests/integration/recovery-process.test.ts), `outbound MCP transport loss after the remote effect`: close the real HTTP listener after receipt, retain one failure/result, suppress duplicate provider events, then restore the cached result in a new voice generation without a second remote call.                                                                                                         | The outbound connection does not own model context. [Process cases](../tests/integration/recovery-process.test.ts), `context pressure refreshes active calls`, prove the common call journal is refreshed without invoking tools.                                                                                 |
| Idle close and reopen            | [Process cases](../tests/integration/recovery-process.test.ts), `SIGKILL while idle provider is closed` and `SIGKILL while idle provider is waking`: restore history and completed journal results after closure or an opening that never became ready.                                                                                                                                                  | [Idle relay cases](../tests/unit/idle-relay.test.ts), `return after early idle closure resets local policy`, start the policy over when the caller returns.                                                                                                                                                                                                     | [Idle relay cases](../tests/unit/idle-relay.test.ts) retain cumulative budget and separate wake ceiling checks.                                                                                                                                                                                                                                                                                                                  | [Process cases](../tests/integration/recovery-process.test.ts), `context pressure refreshes active calls`, preserve provider generation. [Idle relay cases](../tests/unit/idle-relay.test.ts), `speech, output and immediate work prevent idle`, prevent closure during work. No engine-switch event is invented. |
| OIDC browser sessions            | [OIDC cases](../tests/integration/oidc.test.ts), `SIGKILL retains OIDC login and logout`: a signed-in cookie survives crash, an unfinished login transaction cannot replay, logout remains revoked after the next crash, fresh login works.                                                                                                                                                              | [OIDC cases](../tests/integration/oidc.test.ts), `verified email matching is case-insensitive, credentials rotate, and hashed sessions survive restart`, reuse a cookie over separate connections and reject rotated credentials.                                                                                                                               | [OIDC cases](../tests/integration/oidc.test.ts), `OIDC provider disconnect during callback`, fail the interrupted login without creating a session or revoking an existing one. The existing key-rotation case covers renewed signing keys. Voice-provider loss does not own OIDC state.                                                                                                                                         | Not a model-context operation. OIDC credentials never enter the voice-state brief. [OIDC cases](../tests/integration/oidc.test.ts) separately prove browser authentication and bearer REST separation.                                                                                                            |

## Summary and prepared-call checkpoints added after the main merge

The execution-state context-pressure case runs with summarization disabled.
Its column proves restoration of tools, agents and back-channel state only.
It does not cover the conversation journal or summary introduced by
DR-1113 (Laufende Gesprächszusammenfassung durch ein zweites, günstiges Modell für lange Sprachsitzungen ergänzen).
The following additional process cases cover those persistence boundaries:

| Crash checkpoint                                                      | Persisted evidence after normal bootstrap                                                                                                                                                                                                |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Conversation journal insert, before summary request                   | Same role-labelled entries and cursor. One later synthetic summary request advances the cursor, deletes only its batch and settles one reservation. Another crash retains summary and settled charge. New entries use a higher sequence. |
| Summary request has reserved its full budget and is awaiting a result | Cursor remains unchanged and input remains pending. Restart retains exactly one full reservation. The configured cap prevents another request or reservation, with an explicit budget-exhausted event.                                   |
| Summary save has committed, before budget settlement                  | Summary and cursor survive together, the summarized batch stays deleted, and the full reservation remains conservative. Restart does not resummarize that batch or add a charge. New entries use a higher sequence.                      |
| Tool journal has committed requested, before running/effect           | No external effect exists. Restart marks the same call unknown and refuses to execute it. A fresh call still works.                                                                                                                      |

These are the `SIGKILL at summary journal/reserved/saved checkpoint` and
`SIGKILL after call journal commit but before the effect starts` cases in
[the process suite](../tests/integration/recovery-process.test.ts).
The child uses the production summary worker with an offline summarizer,
a manually triggered scheduler and synthetic prices. A synchronous park after
summary save or call-journal commit makes the kill boundary exact. It changes
only test-process objects. Reservations describe internal accounting, not an
observed provider invoice.

Still not covered by this matrix: a crash inside an uncommitted SQLite
transaction,
summary work concurrent with voice-client/provider loss, and summary injection
under context pressure in the same SIGKILL cases. Existing summary suites
separately cover renewal, idle wake and context-pressure injection. No paid
summarizer or real-provider billing behavior is verified.

## Negative controls

[Recovery sensitivity cases](../tests/integration/recovery-sensitivity.test.ts)
rerun selected assertions in disposable subprocesses. A preload fixture disables
one mechanism during module loading. Production files remain unchanged.
Each control must fail on an assertion, not a loader error, crash or timeout:

| Disabled mechanism                     | Required failing assertion                              |
| -------------------------------------- | ------------------------------------------------------- |
| Call journal deduplication             | Completed call keeps one external effect after restart. |
| Startup recovery for running calls     | Interrupted call becomes unknown.                       |
| Startup recovery for agent runs        | Interrupted task becomes unknown.                       |
| Startup recovery for delivery attempts | Pending attempt becomes accepted or interrupted.        |
| Context threshold refresh              | Current execution state reaches the provider.           |
| Durable OIDC logout                    | Revoked cookie remains rejected after restart.          |

These controls fail against deliberately disabled mechanisms. The unmodified
starting runtime already implements these paths; this increment adds the
missing crash tests and executable proof that their assertions detect removal.

## Evidence boundaries

The provider and agent protocols are synthetic. Real loopback listeners and
separate OS processes exercise the production bootstrap, dispatcher, stores and
transport clients. Checkpoints establish when to kill a child; they do not prove
power-loss durability or the state of an unreachable remote service.

Unknown tool effects and agent answer forwarding require reconciliation. Direct
agent MCP invocations have no durable provider call ID and do not gain an
exactly-once guarantee from these tests. Synthetic delivery tests state
transitions, not acoustic playback or human perception. Real provider behavior,
phone suspension, paid calls, summary quality, neutrality and release acceptance remain
outside this ticket.

## Core effect-gate relocation

The dispatcher and process recovery assertions remain unchanged after moving
journal control and the authorization/execution sequence into core. Run
`tests/unit/effect-gate.test.ts` for direct, provider-independent proof of
prepare, running, `pre_tool`, handler and finish ordering, denial without an
effect, duplicate suppression and unknown outcomes after interruption.
`tests/integration/effect-gate.test.ts` also checks that direct MCP agent calls
retain their background cancellation scope without a provider journal.
Its negative control skips the gate's running transition during child module
loading. The full sequence assertion must fail on the missing transition,
not on a loader error or timeout. This adds no stronger effect guarantee.

## Built-in model tasks

[Built-in integration cases](../tests/integration/builtin.test.ts) exercise the
real bootstrap and SDK against a local compatible server. A voice tool submits
a task, its inner call records an external file effect, and SIGKILL stops the
server before that call returns. Reopening the same database preserves task and
call IDs as unknown. Repeating the durable submission key or the voice call
returns the same acceptance and never sends another model request or effect.
A completed-effect checkpoint preserves the completed task and journal result.

The same suite renews the voice provider while an inner effect is pending and
checks that the task remains running, finishes once and enters attention.
A real task subprocess survives that foreground interruption. Its own task
cancellation terminates its group and leaves the uncertain effect unknown.
The unit task-gate cases separately cover a pending authorization hook, original
canonical argument validation, frozen-catalog enforcement and an unknown result
returned as an external envelope. No automatic effect retry or loop resume is
claimed. Real Ollama, microphone and acoustic playback remain manual acceptance.

## Parallel ACP recovery

The process case `SIGKILL restores two parallel ACP tasks and a queued task as
unknown without spawning or resubmitting` in
[the recovery suite](../tests/integration/recovery-process.test.ts) starts two
real ACP children with separate questions and leaves a third task queued.
After SIGKILL and production bootstrap, all three durable task identities and
member generations remain, every state is unknown, and orphaned questions expire.
Retries return the original acceptances. The peer-side process and prompt log
stays unchanged. Neither running nor queued work resumes automatically.
This proves crash recovery with synthetic peers, not remote-effect completion.

## Agent work after hangup

[Agent continuation tests](../tests/integration/agent-continuation.test.ts)
send the same project-test request from conversation A through `agent_submit`
to a local Agent Client Protocol (ACP) subprocess and to a configured
`external-mcp` agent. The external agent runs independently, returns its
acceptance through a mapped Model Context Protocol (MCP) tool over HTTP, and
posts authenticated task events through the agent back channel.
[A caller using the agent jobs API](backchannel.md#agent-jobs) can also submit
an ACP job. That API still runs the agent process on the OVH host, as exercised
by [the ACP session tests](../tests/integration/acp-session.test.ts).

| Interruption                         | Local agent via ACP                                                                                                                                      | External agent via `external-mcp`                                                                                                                                                                                             |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hang up in A, talk in B, return to A | One confirmed prompt keeps running. A records one result with the task ID and agent name.                                                                | The peer acknowledges one submission. Its completion callback, including a retry, produces one result in A with the task ID and agent name. A different sender is rejected.                                                   |
| Connection loss                      | The voice client reconnects with the same pending permission. Losing the agent process makes its outcome unknown.                                        | The voice client reconnects with the same pending permission. If the MCP endpoint becomes unreachable, a status read makes the task unknown. The same submission key returns the original acceptance.                         |
| OVH process killed after acceptance  | The unfinished task becomes unknown. Its unanswered permission expires. An old answer is rejected and retrying the submission key starts zero processes. | The unfinished task becomes unknown. Its unanswered permission expires. Startup does not reattach the outstanding task. The late callback and old answer fail. Retry returns the first acceptance and sends zero submissions. |
| Input while the agent is reachable   | After reconnect, one explicit rejection reaches the subprocess. An identical retry has no further effect.                                                | The configured sender can open one permission, including after a repeated event. After reconnect, one explicit rejection reaches the mapped answer tool. An identical retry has no further effect.                            |

## Sent MCP requests

A request that has left for its MCP peer outlives the provider session. Each
case holds the peer's reply, counts requests and effects at the peer, and checks
that exactly one result lands in the conversation that sent the request. The
cases live in [`mcp-handoff.test.ts`](../tests/integration/mcp-handoff.test.ts).

- **Provider loss and reconnect.** One request, one effect, one `task_reply`.
  The old call ID gets no output on the new provider.
- **Final provider loss and hangup.** The Task stays open and answers once. The
  call is not marked unknown.
- **Barge-in cancellation from the model.** The request continues and its
  result arrives once.
- **Switch to another conversation.** The result lands in the first
  conversation. The second conversation receives nothing.
- **Switch while the dispatch is announced.** The announcement comes after the
  SDK call, so the request still goes out exactly once.
- **Barge-in while the journal stores the result.** The model withdrew the call,
  so the result is announced in the sending conversation and not submitted.
- **Orderly shutdown after the hand-over.** The recovery entry stays. The next
  start repeats the request with the same key, so the peer sees one effect. A
  peer that already finished it returns its result, which arrives once.
- **Plain MCP call without Tasks.** The journal ends `succeeded` and the
  result arrives once as a message.
- **Provider change between journal result and delivery.** The result is
  announced once in the sending conversation instead of being dropped.
- **Provider change at the prepared journal entry, or before the connection is
  up.** The call is `cancelled` with delivery `not_sent`. The peer sees zero
  requests.
- **Start after a crash with another conversation selected.** A voice call left
  unfinished in a conversation without a loaded runtime becomes `unknown`.

For a separate **asynchronous tool** case, an MCP Tasks peer returns a task
handle to `mcp_call`. OVH polls that handle and stores one reply in the
original conversation. A temporary HTTP failure preserves the last observed
status, and an invalid reply leaves the result unknown without a second tool
call. The tests observe `input_required` before and after OVH restarts. Input
remains the peer's responsibility. The reply can arrive without a voice call.

B receives no transcript or model input from A in the tested window. Returning
to A exposes the same result. The tests count processes, prompts, MCP tool
calls, task polls, terminal replies and permission answers at the protocol
boundaries. Recording the result adds zero model response requests or
dispatcher turns in the tested profile with summarization disabled.
An injected second ACP submission fails the one-task assertion. The unmodified
runtime passes. The scripted peers establish protocol behavior. Provider
billing, vendor-specific continuation and acoustic playback need separate
evidence.

An existing agent can continue its accepted turn under its own authority and
billing. Saving an arriving reply is a separate OVH operation. A new model API
request from OVH would have its own cost. Before expanding the interface,
decide whether OVH should initiate paid coordination after hangup and what
permission and budget would cover it. Also decide how someone should resolve
remote input or reconcile an unknown outcome when the integration provides no
answer or recovery operation.

For a **task that a session takes itself** (`backend = "pull"`), a restart keeps
a waiting task `queued` with its original deadline. A deadline that passed while
OVH was off fails the task before anyone can take it. A taken task becomes
`unknown`, is never handed out again, and still accepts the report of its holder.
[Mailbox cases](../tests/integration/agent-mailbox.test.ts) cover these paths.
