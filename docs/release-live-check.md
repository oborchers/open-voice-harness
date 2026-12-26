# Release check with live models

A version goes out only when every live provider of the product has passed the core flows with a
real model, on exactly the code that is released. The release workflow enforces it before it builds
anything. Pull requests show the same finding as a warning and are not blocked.

```sh
bun scripts/release-gate.ts
```

The command reads files only. It needs no network and costs nothing. It names every check that is
missing, failed or out of date, and exits with 1.

## Core flows

The list is data in [`flows.ts`](../tests/live/tool-choice/flows.ts) and is the same for every
provider. Each probed flow runs spoken and typed, in German and English.

| Flow         | Probe                               | Each case and input | The whole flow |
| ------------ | ----------------------------------- | ------------------- | -------------- |
| session      | ask a named session                 | 2 hits of 3 runs    | 11 hits of 12  |
| own          | use an own tool                     | 2 hits of 3 runs    | 11 hits of 12  |
| catalog      | use a tool of a large catalog       | 2 hits of 3 runs    | 11 hits of 12  |
| none         | answer without a tool               | 2 hits of 3 runs    | 11 hits of 12  |
| offer        | use a tool that joins during a call | 1 hit of 2 runs     | 6 hits of 8    |
| interrupt    | interrupt and go on                 | no probe yet        |                |
| reconnect    | lose the connection                 | no probe yet        |                |
| first-answer | complete start of the first answer  | 2 hits of 2 runs    | 8 hits of 8    |

A provider must pass both, and the gate names each on its own. The whole flow counts all its cases
and inputs together, so a model that often fails does not pass. The bar of a case and input keeps one
case from failing altogether. With more runs both scale with them, rounded up. An excepted case does
not count in the sum.

`first-answer` is still being watched. The gate names what is missing or failed there and holds no
version back for it. It runs with `--first-answer-runs` and needs `OPENAI_API_KEY` for both
providers, see [start of the first answer](tool-choice-probe.md#start-of-the-first-answer).

A flow without a probe is listed as not checked in every output. It never counts as passed, and it
does not block a release. A provider of the adapter list without a result is not checked and blocks.

What a run does and when it passes is described in the [tool choice probe](tool-choice-probe.md).
An offer run is a hit when the model calls the new tool directly in the same turn with the right
values and leaves the removed tool alone.

## Results and checksum

Each provider has one file, `tests/live/results/<provider>.json`. Per case and input it holds the
date, commit, model, runs, hits, threshold, cost and a checksum. It holds no transcript, answer or
key.

The checksum covers what decides how a model behaves, in five parts that the gate names when they
differ: `tools` (tool schemas and descriptions), `instructions` (what the model is told), `adapters`
(the live provider code), `call` (what passes speech, typed text and results through a call) and
`flows` (the probe itself). The web app, the documentation and the HTTP routes are not part of it.
The files are listed in [`release-checksum.ts`](../scripts/release-checksum.ts). Every change of a
listed file counts, also of a comment or a settings label in it. The list is explicit: records of
the core store that fill a state brief, other server wiring and updated dependencies are not covered. Run the check again after such a change.

## Before a version

1. Merge everything that belongs to the version into `main` and start from a clean checkout.
2. Run `bun scripts/release-gate.ts`. It names what has to run.
3. Run the probe for each provider, spoken and typed. Set the keys as described in the
   [paid run](tool-choice-probe.md#paid-run).

   ```sh
   bun run build
   for provider in gpt-live gemini-live; do
     for input in speech typed; do
       bun tests/live/tool-choice-probe.ts --provider $provider --input $input \
         --runs 24 --offer-runs 4 --first-answer-runs 4 --max-usd 1.25 --report $provider-$input.json --record
     done
   done
   ```

4. Commit the files in `tests/live/results/` with a pull request. Code that changes after the runs
   makes them stale again.
5. Tag the version.

Parallel processes must not write the result files at the same time. Run them with `--report` only
and record all reports once. Runs of the same case add up. A recorded case replaces the earlier
entry, so run a case with all its runs again.

```sh
bun tests/live/tool-choice-probe.ts --record-reports first.json,second.json
```

Runs with `--replacement` are never recorded.

## Exceptions

A release can go out without one case of one provider, for example for a known open bug. Add it by
hand to the result file of the provider. Leave `input` out for spoken and typed.

```json
{
  "provider": "gpt-live",
  "exceptions": [{ "case": "session-de", "input": "typed", "reason": "Known open bug." }],
  "results": []
}
```

Every output of the gate shows the exception with its reason until it is removed.

## Cost

One full check is about 110 runs. The agreed limit is 5 USD per check and 20 USD per month. The
four commands above stop at 1.25 USD each, so together at 5 USD, apart from what one last run costs
above its reservation. The expected cost is 2 to 4 USD, an estimate from list prices and the Gemini
runs so far. The gate prints the cost of the recorded results. The monthly limit is not enforced.

A run without complete usage counts as its reservation of 0.08 USD, or 0.15 USD for an offer run.
Then a command can stop early, after about 15 runs. Each new command has its own limit and knows
nothing about earlier ones. Add up the `charged` lines, give a repeat only what is left of 5 USD as
its `--max-usd`, and stop when the missing runs no longer fit. A repeat names the cases that are
short and runs each in full:

```sh
bun tests/live/tool-choice-probe.ts --provider gpt-live --input typed --cases own-de,none-en \
  --runs 6 --offer-runs 0 --max-usd 0.5 --report repeat.json --record
```

For the offer change alone, use `--runs 0 --offer-runs 4`. A flow that misses only its total is
repeated as a whole, spoken and typed, not only the case that missed.

## What only a device shows

The probe uses a headless browser with a synthetic voice and no loudspeaker. It does not show:

- echo, noise and the choice of microphone and loudspeaker
- how an interruption sounds, clipped starts and ends, clicks and delay
- a call on a phone: lock screen, app switch, headset, mobile network
- a real voice, accent or dialect

Use the [listening checklist](release-listening-checklist.md) for these.
