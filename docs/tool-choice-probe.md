# Tool choice with live models

A repeatable probe that shows whether a live model carries out a request with the tools of Open
Voice Harness. It is never part of `bun run check`.

## What one run does

It starts the real runtime with a fresh home and the profile that `ovh setup` writes, with all
tools of OVH, two agents that do nothing and two local MCP servers without effect: `desk` with 19
tools and `warehouse`, too large for a start offer. It opens the web app in a headless browser with
a silent microphone and types one request into the running voice call. Approvals stay at their
default, so a model cannot run a command or change a file. The read-only file tools need no approval.

| Kind    | Request                                      | Passes when                              |
| ------- | -------------------------------------------- | ---------------------------------------- |
| session | ask a session whose name looks like an agent | `desk` `ask_session` got that name       |
| own     | show a list beside the conversation          | the `artifact` tool opened it            |
| catalog | where is a shipment                          | the tool of the large catalog was called |
| none    | mental arithmetic                            | no tool was called                       |

Each kind exists in German and English. A run fails on a wrong target, wrong or invented values, a
second effect, a claim of success or failure that the calls do not support, or no answer in time.
Searching and reading are allowed and counted. A provider passes with 19 of 20 runs.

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
probe must fail.
