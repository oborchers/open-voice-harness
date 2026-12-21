# Agent acceptance

A single real subscription-backed run passed on 2026-12-11 in the assigned
disposable Git repository. No existing user session was controlled.

- Adapter: `@agentclientprotocol/codex-acp@2.13.0`.
- Published package source commit: `71ac83e8f1cef0ebf2d9d4187c534c8005ac2dd2`.
- Bundled Codex executable: `0.172.0`.
- ACP: v1, advertised adapter version checked at initialization.
- Selected rule file: final output contained `RULE_SEEN_X7`.
- Selected native skill: final output contained `SKILL_USED_V4`.
- Actual local MCP tool call: the server recorded `echo` with
  `{"text":"skill verification"}` and returned `MCP_CALLED_K9`.
- The real agent ran `bun test`: one passed, zero failed.
- Task completed, with its output and notification readiness persisted.
- After shutdown, the adapter PID and its process group were absent.
- Exactly one task was run. It consumed subscription quota. No separate API
  invoice or token-cost figure was supplied, so no monetary cost is inferred.

Reproduce only when another paid run is authorized:

```sh
CODEX_HOME=/path/to/disposable-repository/codex-home bun run test:agent-live /path/to/disposable-repository /path/to/codex-acp
```

Authenticate the CLI separately inside that disposable `CODEX_HOME` before
running the probe. Never copy or print credentials. The probe verifies its real
path stays inside the disposable repository. It also refuses to reuse a
directory containing a previous probe configuration.

The first recorded evidence run used the existing CLI login and native store,
rather than a separate disposable `CODEX_HOME`. This deviation was reported to
the coordinator. After review, future probes require an explicit disposable
native home. No second paid run was made. Login-path inheritance and exclusion
of unrelated server secrets are covered by free subprocess tests.
It writes a local evidence report, registers a deterministic stdio MCP server,
and closes the backend in `finally`. Its permission handler only selects
`allow_once` for this probe's fixed `bun test` action, using the normal REST
answer operation. Production permission policy is unchanged.

Free automated checks use scripted ACP/MCP peers, including a real subprocess.
They cover exact permission choices, merged tool-call details, forms, decline,
expiry, idempotency, status/result/cancel, stale generations, crashes and process
group cleanup. No paid service is part of `bun run check`.

The pause-policy increment owns the eventual spoken announcement. This change
supplies task/request state and `AttentionSignal`, with no parallel message
queue or independent Live dispatcher. Consequently, this acceptance establishes
real agent execution and notification readiness, not acoustic delivery.

## Voice task control

`agent_list` reports the execution route of each configured agent. A built-in
agent calls a model API directly through OVH. With an Agent Client Protocol
(ACP) or external Model Context Protocol (MCP) integration, the agent manages
access outside OVH and may still incur charges. These routes describe how
execution is connected. The agent's account, subscription and price are unknown
to OVH.

Model controls stay in the composer. Agent settings describe each agent's billing
route. The route at acceptance is recorded on each task and shown in its
status, result and conversation history. Older tasks and adapters without a
declared route show an unknown route. A replay with the same idempotency key
keeps the original task and route.

An accepted task stays with its chosen agent. OVH sends each built-in model
request once and records the outcome it can observe. It does not retry the
request or start work on another backend to recover an uncertain result.

The voice tools share the existing effect gate and durable call journal:

| Spoken request         | Tool             | Observed behavior                                                                                                |
| ---------------------- | ---------------- | ---------------------------------------------------------------------------------------------------------------- |
| What is running?       | `agent_tasks`    | Ten session tasks per page, active first, then recent finished tasks, with agent, title and observed state.      |
| Has that task started? | `agent_status`   | Reads that task before answering. `starting` and `accepted` do not prove a running agent.                        |
| Include another detail | `agent_steer`    | Requests a follow-up on the exact task only when a current read confirms `canSteer: true`.                       |
| Cancel that task       | `agent_cancel`   | Returns a permission question containing the agent and task title. No cancellation yet.                          |
| Yes, cancel it         | `request_answer` | The exact confirmation option requests cancellation once. `cancel_requested` does not prove the backend stopped. |

The task list returns `total`, `offset`, and `nextOffset`. Pass `offset: null`
for the first page, then the returned offset to continue. Only active tasks on
the selected page are refreshed from the backend. Finished tasks sort by their
recorded finish time, most recent first.

The `agent_status` and `agent_tasks` voice results report `canSteer` for each
task. A tool declaration or another agent's support does not establish support
for the target. Before sending the follow-up, the service checks the target
again. A repeated provider call is replayed from the journal. A successful
response says `requested`, which confirms neither delivery nor execution.
If steering is unavailable, the voice model reports it and can check status,
wait for an active task's result, or read a finished task's result. It cannot
replace a follow-up by submitting new work.

Cancellation uses the normal pending permission path. The voice model must read
back the question, wait for the user's spoken answer, and submit its exact option.
Decline leaves the task running. Questions have no deadline by default. An agent's
optional `requestTimeoutMs` also bounds its voice cancellation questions.
Direct `AgentTasks.cancel` remains direct for other callers. This increment adds
no REST or MCP cancellation endpoint.

Profiles own the spoken text through `agent_cancel_question` (with `{agent}` and
`{title}`), `agent_cancel_confirm`, and `agent_cancel_decline`. Shared
`agent_task_instructions` reach both the voice model and its dispatcher. They
require reading real status, naming an unavailable requested agent before any
switch, and avoiding duplicate delegated research. When a tool that forwards a question to another session fails, the model names the failure, waits, offers a retry only for a confirmed failure and uses neither `agent_submit` nor its own search as a substitute without the user's agreement. `agent_list` marks entries as local agents (`kind: local_agent`) so a name such as `codex` is not mistaken for a session such as `project-codex`. The rule lives in the separate profile string `session_failure_instructions`, which the live voice model, the dispatcher and the text route all receive. A profile that overrides `agent_task_instructions` keeps it. For an unknown outcome the model says the request may have arrived and asks before it repeats anything. If the voice model already
searched itself, it must distinguish that search from the agent's result.
English defaults and the German example supply these strings.

`tests/integration/voice-task-control.test.ts` exercises a fake agent over the
real voice socket and dispatcher without a paid service. It verifies observed
list/status, a single forwarded follow-up under replay, target readback data,
no cancellation before confirmation, rejection of an invented option, decline,
configured expiry, once-only confirmation, terminal tasks and an explicit unknown
status when a backend read fails. It also checks a 25-task session across three
pages, active-first ordering, recently finished tasks, foreign-session exclusion,
and the number of backend status reads. It also checks that both model instruction sets
receive the profile rules. These tests prove tool behavior and instruction
assembly. They do not prove acoustic playback or a free-form model's compliance.
