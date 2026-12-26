# General ACP launcher acceptance

The `acp` backend uses ACP v1 without a vendor version lock. The
`codexAcpVersion` export records a previously tested version.
ACP profiles use a lazy process pool. Each direct
process carries one task, and each named profile defaults to two active tasks.

Free automated evidence covers both Codex and Claude peers through the shared
backend conformance suite. Real subprocess tests cover startup, environment
isolation, model defaults, argument preservation, permissions, timeout,
cancellation and loss. A timeout or unanswered permission returns cancelled.
No test or launcher automatically selects an allow option. Parallel process, queue and restart cases extend the process and recovery suites.

Real ACP session startup passed on macOS with
`@agentclientprotocol/codex-acp@2.14.0` and
`@agentclientprotocol/claude-agent-acp@0.117.1`. Both processes closed afterwards.
OpenCode, Gemini, Qwen and Windows remain untested. All backends remain opaque:
permission requests do not prove complete effect visibility or enforcement.

Two bounded programmatic voice attempts did not complete spoken acceptance.
This is a historical record of the earlier PCM audio path, which is gone. Voice
now runs over WebRTC.
The first reached Claude but exhausted its native budget after the first
response. Normal CLI settings selected a more expensive model and a large
startup context. The native budget was honored as a stopping condition after
that response, rather than a hard ceiling on its cost. Specifying an SDK model
option alone did not override the adapter's user-model resolution. The optional
OVH `harness_model` field uses the native environment mapping instead.

The second attempt transcribed the input but created no agent task. The driver
sent PCM without the browser's speech-activity controls. A deterministic offline
regression reproduced provider closure during PCM input without those controls,
and kept it open with them. The driver then sent activity transitions. The
second attempt's exact event trace was not retained, so this reproduction proved
the driver defect without claiming it was the only cause of that attempt.

The first attempt reported 0.6990386 USD of native agent cost and 46 Live seconds
(estimated 0.0383333 USD). The second reported 14 Live seconds (estimated
0.0116667 USD), with no agent process. Known amounts total about 0.7490 USD;
Responses delegation cost is additional and unmeasured. Both voice sessions
closed. No successful end-to-end voice result or acoustic playback is claimed.
No third paid attempt was made.

An unpaid isolated startup also verified the optional native settings mechanism:
the requested smaller model was selected, hooks were disabled, only explicit
settings were loaded, and the context listed no instruction files or MCP
servers. This is a deliberately selected alternative. The shipped Claude
profile respects the CLI's normal settings, including its model and hooks.
No user settings or credentials were changed by OVH.

Spoken acceptance is assigned to the owner's manual function test after merge.
Follow [the Claude profile instructions](../examples/acp/README.md), keeping the
isolation blocks commented. A read-only file request must reach Claude and its
actual summary must return by voice. This remaining manual test is explicit,
not represented as a passing automated result.

The optional `tests/live/acp-voice-probe.ts` accepts a 24 kHz mono PCM16 WAV and
an output report path. Supply a spoken read-only request for `probe.txt` through
your secret-provider wrapper. It creates its own disposable file, uses the
standard Claude profile and existing login, declines permission requests, caps
the voice session at 60 seconds and the native task at three turns with a
0.90 USD stopping threshold. That threshold cannot guarantee a pre-response
cost ceiling. Its receipts remain uncertain, as all WebRTC receipts do.
This probe is never part of `bun run check` and requires separate paid-run
authorization.

## Task activity evidence

The activity projection follows the official ACP v1
[tool calls](https://agentclientprotocol.com/protocol/v1/tool-calls) and
[agent plan](https://agentclientprotocol.com/protocol/v1/agent-plan) contracts.
This client does not advertise the optional identified-plan capability, so
adapters use legacy `plan` checklists. Unknown extensions remain unclaimed.

| Adapter                                                      | Subagent evidence                                                                                                                                                                                                                 | Plan evidence                                                                                        |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Claude Code, `@agentclientprotocol/claude-agent-acp` 0.117.1 | Exact `name: Task` or `Agent`, also `_meta.claudeCode.toolName` on updates. A background launch retains `run_in_background` as a boolean. Completing that launch does not complete the child.                                     | `TodoWrite` and task checklist operations emit whole `plan` snapshots.                               |
| Codex, `@agentclientprotocol/codex-acp` 2.13.0               | Collaboration `rawInput` has `senderThreadId`, `receiverThreadIds` and `agentsStates`. Only `spawnAgent` with this structure marks a launch. Child status comes from `agentsStates`, including later `wait` or interaction calls. | Structured plan events map `step` to `content`, `inProgress` to `in_progress`, priority to `medium`. |

Claude source revision is `b8e62260816aa7dcc0840cc4b2cd2dedc758bb78`:
[renderer](https://github.com/agentclientprotocol/claude-agent-acp/blob/b8e62260816aa7dcc0840cc4b2cd2dedc758bb78/src/tool-calls/renderer.ts),
[Agent reporter](https://github.com/agentclientprotocol/claude-agent-acp/blob/b8e62260816aa7dcc0840cc4b2cd2dedc758bb78/src/tool-calls/reporters/agent.ts),
[plan mapping](https://github.com/agentclientprotocol/claude-agent-acp/blob/b8e62260816aa7dcc0840cc4b2cd2dedc758bb78/src/sdk-to-acp.ts).
Codex source revision is `71ac83e8f1cef0ebf2d9d4187c534c8005ac2dd2`:
[collaboration reporter](https://github.com/agentclientprotocol/codex-acp/blob/71ac83e8f1cef0ebf2d9d4187c534c8005ac2dd2/src/tool-calls/reporters/CollabAgentReporter.ts),
[child activity reporter](https://github.com/agentclientprotocol/codex-acp/blob/71ac83e8f1cef0ebf2d9d4187c534c8005ac2dd2/src/tool-calls/reporters/SubagentActivityReporter.ts),
[plan mapping](https://github.com/agentclientprotocol/codex-acp/blob/71ac83e8f1cef0ebf2d9d4187c534c8005ac2dd2/src/CodexEventHandler.ts).

Codex child activity records carry `agentThreadId`, `agentPath`, `activityKind`.
Root activity is excluded. `started` establishes observed running, `completed`
establishes completion, and `interrupted` maps to cancelled. `interacted` alone
establishes no new running state. Completion of the activity tool itself says
nothing about child completion. Child IDs deduplicate reports across tools.
Collaboration child states map pendingInit to pending, running to running,
completed to completed, interrupted/shutdown to cancelled, errored to failed and
notFound to unknown. Free-form titles alone never establish child identity.
Claude background children have no demonstrated completion notification in these
fixtures. They remain last-observed running until the parent snapshot becomes
historical or unknown. This is a stated evidence limit, not a complete child census.

`tests/fixtures/acp-activity` contains selected unmodified update payloads from
these free upstream scenarios at the revisions above:

- Claude `src/tests/acp-scenarios/origin-main/plain/subagent-task-legacy.jsonl`
- Claude `src/tests/acp-scenarios/origin-main/plain/subagent-agent-async.jsonl`
- Claude `src/tests/acp-scenarios/origin-main/plain/todo-write.jsonl`
- Codex `src/__tests__/CodexACPAgent/data/plan-checklist-update.json`

The tests replay these payloads through a free scripted ACP peer. Codex
collaboration and child lifecycle cases use synthetic payloads derived from the
pinned reporter structures. They are protocol evidence, not live model runs.
The full path test reads a recorded task and plan through the voice tool, REST,
MCP and the session report. A burst test sends 1,000 metadata updates and verifies
one coalesced journal write, immediate status changes and a final flush. No paid
probe was needed or performed for this increment. Probe cost: USD 0.

## Parallel tasks and queue

ACP profiles default to `maxConcurrentTasks = 2` and have no queue size cap.
The runtime profile defaults to `agent_process_limit = 4` across all named ACP
profiles. Either process cap can be disabled with zero. A positive `queueLimit`
sets a queue size cap. Four direct processes are a moderate default for a 16 GB
machine when each CLI uses several hundred MB. Actual memory depends on the
CLI, context and its own children. This is sizing guidance, not a measured cap.

No process starts at bootstrap or `agent_start`. Each admitted task starts a
fresh process. The task creates a new session or explicitly continues an owned
session. Starting and exiting processes occupy slots until stdio closes. CLI descendants do not count as separate slots, and
process-group shutdown still terminates them. Waiting tasks consume no process.
Tasks start in acceptance order among those whose profile has a free slot.
A blocked profile does not prevent another eligible profile from using a slot.

`agent_submit` initially returns `accepted/starting`. `status` then expose `queued`, `starting`, or the confirmed task state.
Queued status includes the profile's `agent_queued` spoken template. The German
example says: "Der Auftrag wartet auf einen freien Platz." No start deadline
runs while queued. Startup can wait indefinitely. A configured start deadline begins at admission.
Running is confirmed with the actual new or loaded session reference. Queue cancellation
is immediate and never spawns a process. Active cancellation affects only its
own process and remains requested until the peer confirms cancellation or is lost.

A full configured queue fails with `rejectionCode: queue_capacity`. A repeated key
retains its first acceptance and never bypasses the queue or resubmits after a
loss. Every task has a persisted `taskGeneration` in addition to the pool's
backend generation. Outputs, activity and questions route to their own member.
Completion or loss closes that member and permits a new explicit task.

`tests/conformance/parallel.ts` runs against synthetic Codex and Claude peers
with two outstanding prompts. Unit cases cover queue order, queue cancellation,
queue overflow, handshake failure, stale callbacks and real-exit slot release.
`tests/integration/acp-pool.test.ts` exercises real children across two profiles.
The process recovery case kills OVH with two active tasks and one queued task,
then verifies all three unknown with no new process or prompt on restart or
idempotency retry. No paid model run or spoken acoustic acceptance is claimed.

## Session settings, continuation and full output

[`tests/integration/acp-session.test.ts`](../tests/integration/acp-session.test.ts)
uses a scripted stdio agent to assert actual session requests. It covers
dependent option catalogs, grouped selectors, boolean values, dedicated
model and mode setters, peers with and without session loading, and new
turns after a lost connection. The test reads full result pages through
the voice tool and the token-scoped job interfaces. Stored results
remain readable after a restart. No paid provider is required.
