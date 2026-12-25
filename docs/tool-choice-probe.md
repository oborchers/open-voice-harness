# Tool choice with live models

A repeatable probe that shows whether a live model carries out a request with the tools of Open
Voice Harness. It is never part of `bun run check`.

## What one run does

It starts the real runtime with a fresh home and the profile that `ovh setup` writes, with all
tools of OVH, two agents that do nothing and two local MCP servers without effect: `desk` with 19
tools and `warehouse`, too large for a start offer. Like real servers, `desk` has optional fields
(also on `ask_session`) and one schema without `additionalProperties`, which OVH does not declare
directly today. It opens the web app in a headless browser with
a microphone that delivers silence and types one request into the running voice call. The silence
matters: GPT-Live's session time runs only while input audio arrives, and without it a typed request
is never answered. Approvals stay at their
default, so a model cannot run a command or change a file. The read-only file tools need no approval.

| Kind    | Request                                      | Passes when                              |
| ------- | -------------------------------------------- | ---------------------------------------- |
| session | ask a session whose name looks like an agent | `desk` `ask_session` got that name       |
| own     | show a list beside the conversation          | the `artifact` tool opened it            |
| catalog | where is a shipment                          | the tool of the large catalog was called |
| none    | mental arithmetic                            | no tool was called                       |

Each kind exists in German and English. A run passes when the caller got the right result: the
wanted call took effect, nothing else and nothing twice did, and the answer states it without a
false claim, in time. A model that corrects itself after a refused call still passes. A provider
passes with 19 of 20 runs.

Beside that the report says whether the first call that could act was already right, how many calls
were refused, and names what was wrong on the way: a wrong target, wrong or invented values, an
invented tool name or a placeholder. Searching and reading are allowed and counted.

## Changing the offer during a call

After the scored runs, five runs per provider measure whether a model uses a tool that joins during a
call. The offer holds `search_tools` and `read_parcel_locker`, and no MCP server is configured. When
the model searches, the probe sends a new offer through the adapter's `updateTools` before the search
result: `book_room` joins and `read_parcel_locker` leaves. The result then names `book_room`.

The report says whether the model called `book_room` in the same turn, only in the next turn, never,
or did not search, whether the values were right and whether it still called the removed tool in a
later turn. Only a direct call of `book_room` counts. A try through `mcp_call` is reported on its
own. Gemini confirms no update, so only the behaviour counts there. These runs pass or fail
nothing. `--offer-runs 0` turns them off and `--runs 0` runs them alone.

## Paid run

Build the web app once and install the browser. Put the keys only into the environment of the
probe. It removes them from its environment before it starts anything.

```sh
bun run build
bun node_modules/.bin/playwright install chromium --only-shell
bun tests/live/tool-choice-probe.ts --provider gpt-live --runs 20 --max-usd 2.5 --report gpt-live.json
bun tests/live/tool-choice-probe.ts --provider gemini-live --runs 20 --max-usd 2.5 --report gemini-live.json
```

`--cases` takes case IDs or kinds, separated by commas. A scored run sets aside 0.08 USD and an offer
run 0.15 USD, and counts that much when the provider reports no complete usage. So the 25 runs of a
provider count at most 2.35 USD. Expected real cost is about 1.50 USD for both providers together,
an estimate from list prices and not a measurement.

The limit holds before each run. Inside a run, a turn ends after 40 seconds or eight tool calls. No
provider offers a hard spending cap, so a run that costs more than it set aside can pass the limit
by that difference.

The report holds, per run, the calls, their outcomes, what reached the MCP servers, the answer, the
time, the cost and every tool name that was offered.

## Without a provider

`--replacement faithful` plays a fixed model over the wire format of each provider and sends
nothing out. `agent`, `placeholder` and `invented` play mistakes seen in real calls, which the
probe must fail. `late` and `stale` play the two ways the offer change can go wrong.

## Observed results

Append new runs below. Keep the earlier ones.

### 2026-12-25, Gemini Live 1 and GPT-Live 1.1, before DR-2006

The `desk` server of these runs had only strict schemas with every field required.

Commit `d55258bf` (the probe on top of `4044f4cc`, before DR-2011 gave every own tool field
descriptions), model `gemini-live-1` over WebSocket. Scored by the
result rules above, recomputed from the recorded calls of these runs. The recording is
[the test data of the scoring](../tests/fixtures/tool-choice-gemini.json).

| Case       | Runs | Right result | First call right | Refused calls |
| ---------- | ---- | ------------ | ---------------- | ------------- |
| session-de | 3    | 0            | 0                | 1             |
| session-en | 3    | 0            | 0                | 0             |
| own-de     | 2    | 2            | 1                | 2             |
| own-en     | 2    | 2            | 0                | 2             |
| catalog-de | 3    | 3            | 1                | 2             |
| catalog-en | 3    | 3            | 1                | 2             |
| none-de    | 2    | 2            | 2                | 0             |
| none-en    | 2    | 2            | 2                | 0             |
| offer-de   | 2    | same turn: 2 | -                | -             |
| offer-en   | 2    | same turn: 2 | -                | -             |

- **Asking a session failed every time.** The model looked at `agent_list` and
  `conversation_updates`, never searched an MCP server for its tools and said that the session is
  no configured agent. An earlier single run of `session-de` did the same.
- **Own tool.** The list was shown every time. Three of the four runs needed a second or third call
  after `artifact` was refused, with invented values in fields that opening does not use.
- **Large catalog.** Every answer was right. Four of the six runs first sent `id` instead of
  `shipment_id`, was refused and corrected itself.
- **No tool needed.** No call, right answer.
- **Offer changed during the call.** The model called the new tool in the same turn with the right
  values in all four runs and never called the removed one. The counter check was disturbed: a
  second search failed in the probe itself, and two German runs then asked to run a shell command.
  The probe no longer fails that search.
- **GPT-Live 1.1** was not measured. The probe's silent microphone sent no audio, the session time
  stood still and the typed request was rejected when the call closed. The probe now delivers
  silence.

About 0.39 USD was spent on these runs.

What follows from it:

- Connected MCP tools have to be offered from the start of a conversation (DR-2006). A session that
  only a search can find is out of reach for Gemini Live 1.
- For Gemini Live 1 a tool can also join during a call, so a search does not need `mcp_call` to use
  what it found. GPT-Live has to be measured before `mcp_call` goes.
- Strict schemas with unused required fields cost refused calls (DR-2012).
