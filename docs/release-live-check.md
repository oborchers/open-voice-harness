# Release check with live models

A version goes out only when every live provider of the product has passed the core flows with a
real model, on exactly the code that is released. The release workflow enforces it before it builds
anything. Pull requests show the same finding as a warning and are not blocked.

```sh
bun scripts/release-gate.ts
```

The command reads files only. It needs no network and costs nothing. It names every check that is
missing, failed or out of date, and exits with 1. A result counts only when it was made with the live
model that a new setup of that provider gets. `--model` compares another one and is never recorded.

## Core flows

The list is data in [`flows.ts`](../tests/live/tool-choice/flows.ts) and is the same for every
provider. Each probed flow runs in German and English, spoken and typed where the table names no
input of its own.

| Flow         | Probe                               | Input        | Each case and input | The whole flow |
| ------------ | ----------------------------------- | ------------ | ------------------- | -------------- |
| session      | ask a named session                 | spoken/typed | 2 hits of 3 runs    | 11 hits of 12  |
| own          | use an own tool                     | spoken/typed | 2 hits of 3 runs    | 11 hits of 12  |
| catalog      | use a tool of a large catalog       | spoken/typed | 2 hits of 3 runs    | 11 hits of 12  |
| none         | answer without a tool               | spoken/typed | 2 hits of 3 runs    | 11 hits of 12  |
| offer        | use a tool that joins during a call | spoken/typed | 1 hit of 2 runs     | 6 hits of 8    |
| interrupt    | interrupt and go on                 | spoken       | 1 hit of 2 runs     | 3 hits of 4    |
| reconnect    | lose the connection                 | spoken       | 1 hit of 2 runs     | 3 hits of 4    |
| first-answer | complete start of the first answer  | spoken       | 2 hits of 2 runs    | 4 hits of 4    |

A provider must pass both, and the gate names each on its own. The whole flow counts all its cases
and inputs together, so a model that often fails does not pass. The bar of a case and input keeps one
case from failing altogether. With more runs both scale with them, rounded up. An excepted case does
not count in the sum.

`first-answer` runs with `--first-answer-runs` and needs `OPENAI_API_KEY` for both providers, see
[start of the first answer](tool-choice-probe.md#start-of-the-first-answer). A typed request comes
back over the same way, so it is checked spoken only.

`interrupt` and `reconnect` run with `--interrupt-runs` and `--reconnect-runs`, are judged by what
the caller could hear and are spoken only, see
[interrupting and losing the connection](tool-choice-probe.md#interrupting-and-losing-the-connection).

A flow without a probe is listed as not checked in every output. It never counts as passed, and it
does not block a release. A provider of the adapter list without a result is not checked and blocks.

What a run does and when it passes is described in the [tool choice probe](tool-choice-probe.md).
An offer run is a hit when the model calls the new tool directly in the same turn with the right
values and leaves the removed tool alone.

## Results and checksum

Each provider has one file, `tests/live/results/<provider>.json`. Per case and input it holds the
date, commit, model, runs, hits, threshold, cost and a checksum. It holds no transcript, answer or
key.

The checksum covers what a result depends on, in parts that the gate names when they differ:
`tools` (tool schemas and descriptions), `instructions` (what the model is told), `adapters` (the
live provider code), `call` (what passes speech, typed text and results through a call), `flows`
(the probe itself) and `connection` (how the page and the server set up, play and recover the media
connection, with the microphone gate, voice detection and the browser's audio device). The first
five make every
result stale. `connection` makes only the results of `first-answer`, `interrupt` and `reconnect`
stale. The rest of the web app, the documentation and the HTTP routes are not
part of the checksum. The files are listed in
[`release-checksum.ts`](../scripts/release-checksum.ts). Every change of a listed file counts, also
of a comment or a settings label in it. The list is explicit: records of the core store that fill a
state brief, other server wiring and updated dependencies are not covered. Run the check again after
such a change. A test follows the run-time imports of the `call` and `connection` files. It fails for
a server ingress or web platform file that is neither listed nor left out with a reason.

## Before a version

1. Merge everything that belongs to the version into `main` and start from a clean checkout.
2. Run `bun scripts/release-gate.ts`. It names what has to run.
3. Run the probe for each provider, spoken and typed. Set the keys as described in the
   [paid run](tool-choice-probe.md#paid-run).

   ```sh
   bun run build
   bun tests/live/tool-choice-probe.ts --provider gpt-live --input speech --runs 24 --offer-runs 4 --first-answer-runs 4 --interrupt-runs 4 --reconnect-runs 4 --max-usd 1.95 --report ../gpt-live-speech.json --record
   bun tests/live/tool-choice-probe.ts --provider gpt-live --input typed --runs 24 --offer-runs 4 --max-usd 1.15 --report ../gpt-live-typed.json --record
   bun tests/live/tool-choice-probe.ts --provider gemini-live --input speech --runs 24 --offer-runs 4 --first-answer-runs 4 --interrupt-runs 4 --reconnect-runs 4 --max-usd 1.25 --report ../gemini-live-speech.json --record
   bun tests/live/tool-choice-probe.ts --provider gemini-live --input typed --runs 24 --offer-runs 4 --max-usd 0.65 --report ../gemini-live-typed.json --record
   ```

4. Commit the files in `tests/live/results/` with a pull request. Code that changes after the runs
   makes them stale again.
5. Tag the version.

Write reports outside the checkout. In the check of 2026-12-27 the whole run took about 50 minutes.
The exit code of a probe covers the scored cases only. A failed `interrupt`, `reconnect` or
`first-answer` still exits with 0, so only the gate decides about a release.

With a budget below 5 USD, lower each `--max-usd` so that the four add up to it. Commit your own
changes before the runs, because a result names only the commit.

The transcription can mishear a short spoken number, such as 42. Compare with what the model says it
said and transcribe the recording once more before you call it a wrong answer.

Parallel processes must not write the result files at the same time. So either run the
commands above one after another, or run at most two at a time without `--record` and record all
reports once. Runs of the same case add up. A recorded case replaces the earlier
entry, so run a case with all its runs again.

```sh
bun tests/live/tool-choice-probe.ts --record-reports ../first.json,../second.json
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

One full check is 136 runs. The agreed limit is 5 USD per check and 20 USD per month. The limits of
the four commands above add up to 5 USD, apart from what one last run costs above its reservation.
The monthly limit is not enforced.

The limit counts an upper bound for each run, told by the cause of what the provider left open:

| Open amount                               | Counted                                                   |
| ----------------------------------------- | --------------------------------------------------------- |
| GPT-Live reported no final time           | the time since its session opened, at the rate per minute |
| Gemini Live priced or reported not all    | the adapter's allowance, unclassified tokens dearest      |
| Transcription of a recording              | 0.003 USD for each started minute, each time it is sent   |
| Anything else, such as an unpriced answer | the reservation of 0.08 USD, or 0.15 USD for an offer run |

The allowance of Gemini Live holds the steps that Google reported. It counts only for a call whose
turns all finished within their time limit and without an error. After a turn that was cut off, a
step can be unreported, and the run counts as its reservation. A Gemini Live `reconnect` run cuts
an answer off on purpose, so it always counts so.

The counted amount of a full check, worked out from the reports of 2026-12-25 and 2026-12-26. The
older ones have no call duration, so GPT-Live counts the longest calls seen with a final time, plus
a margin. The disturbed flows count the mean of their calibration runs, except the reservation for a
`reconnect` run of Gemini Live. It is a forecast and not a measurement:

| Command            | Runs | Counted about | `--max-usd` |
| ------------------ | ---- | ------------- | ----------- |
| GPT-Live, spoken   | 40   | 1.66 USD      | 1.95        |
| GPT-Live, typed    | 28   | 0.92 USD      | 1.15        |
| Gemini Live spoken | 40   | 1.08 USD      | 1.25        |
| Gemini Live typed  | 28   | 0.51 USD      | 0.65        |
| Together           | 136  | 4.17 USD      | 5.00        |

The gate prints the known cost of the recorded results, which is less than what the limit counted.
Each new command has its own limit and knows nothing about earlier ones. Add up the `charged` lines,
give a repeat only what is left of 5 USD as its `--max-usd`, and stop when the missing runs no
longer fit. A repeat names the cases that are short and runs each in full:

```sh
bun tests/live/tool-choice-probe.ts --provider gpt-live --input typed --cases own-de,none-en \
  --runs 6 --offer-runs 0 --max-usd 0.5 --report ../repeat.json --record
```

Do not repeat a failure of the product to get a pass: a recorded repeat replaces the failed entry.
Fix it first, or let the owner decide about an exception. A miss that leaves its flow above the bar
needs no repeat, name it in the pull request.

For the offer change alone, use `--runs 0 --offer-runs 4`. For the lost connection alone, use
`--runs 0 --offer-runs 0 --reconnect-runs 4`, without `--record`
also `--disturbed-language de` to look into one language. A flow that misses only its total is
repeated as a whole, spoken and typed, not only the case that missed.

## What only a device shows

The probe uses a headless browser with a synthetic voice and no loudspeaker. It does not show:

- echo, noise and the choice of microphone and loudspeaker
- how an interruption sounds, clipped starts and ends, clicks and delay
- a call on a phone: lock screen, app switch, headset, mobile network
- a real voice, accent or dialect

Use the [listening checklist](release-listening-checklist.md) for these.
