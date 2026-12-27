# Release check with live models

A version goes out only when every live provider of the product has passed the core flows with a
real model, on exactly the code that is released. The release workflow enforces it before it builds
anything. Pull requests show the same finding as a warning and are not blocked.

```sh
bun scripts/release-gate.ts
```

The command reads files only. It needs no network and costs nothing. It names every check that is
missing, failed or out of date, and exits with 1. A result counts only when it was made with the live
model that a new setup of that provider gets. `--model` compares another one and never counts.

## Core flows

The list is data in [`flows.ts`](../tests/live/tool-choice/flows.ts) and is the same for every
provider. Each probed flow runs in German and English, spoken and typed where the table names no
input of its own.

| Flow         | Probe                               | Input        | First stage | Both stages | Each case and input | The whole flow |
| ------------ | ----------------------------------- | ------------ | ----------- | ----------- | ------------------- | -------------- |
| session      | ask a named session                 | spoken/typed | 8 runs      | 12 runs     | 2 hits of 3 runs    | 11 hits of 12  |
| own          | use an own tool                     | spoken/typed | 8 runs      | 12 runs     | 2 hits of 3 runs    | 11 hits of 12  |
| catalog      | use a tool of a large catalog       | spoken/typed | 8 runs      | 12 runs     | 2 hits of 3 runs    | 11 hits of 12  |
| none         | answer without a tool               | spoken/typed | 8 runs      | 12 runs     | 2 hits of 3 runs    | 11 hits of 12  |
| offer        | use a tool that joins during a call | spoken/typed | 4 runs      | 8 runs      | 1 hit of 2 runs     | 6 hits of 8    |
| interrupt    | interrupt and go on                 | spoken       | 2 runs      | 4 runs      | 1 hit of 2 runs     | 3 hits of 4    |
| reconnect    | lose the connection                 | spoken       | 2 runs      | 4 runs      | 1 hit of 2 runs     | 3 hits of 4    |
| first-answer | complete start of the first answer  | spoken       | 4 runs      | 4 runs      | 2 hits of 2 runs    | 4 hits of 4    |

A flow is measured in stages:

- A first stage without a miss passes the flow.
- A miss within the bars adds the second stage. Then the flow has to meet both bars over all runs:
  its total, and the bar of each case and input, so that no case fails altogether.
- As soon as a bar can no longer be met, the flow has failed and no further run of it is made.
- After a failed flow the other flows still finish their first stage, so that one check shows every
  plain fault. No second stage starts, since no release can go out then anyway.

An excepted case is not run and does not count. The allowed misses of its flow shrink with it, rounded
down.

`first-answer`, `interrupt` and `reconnect` are judged by what the caller could hear and are spoken
only, since a typed request comes back over the same way. They need `OPENAI_API_KEY` for both
providers, see [start of the first answer](tool-choice-probe.md#start-of-the-first-answer) and
[interrupting and losing the connection](tool-choice-probe.md#interrupting-and-losing-the-connection).

A flow without a probe is listed as not checked in every output. It never counts as passed, and it
does not block a release. A provider of the adapter list without a result is not checked and blocks.

What a run does and when it passes is described in the [tool choice probe](tool-choice-probe.md).
An offer run is a hit when the model calls the new tool directly in the same turn with the right
values and leaves the removed tool alone.

## Results and checksum

Each provider has one file, `tests/live/results/<provider>.json`. Per case and input it holds the
date, commit, version, model, runs, hits, unknown attempts, cost and a checksum. It holds no
transcript, answer or key.

`--release` saves every run at once:

- Each attempt is saved as unknown before the provider is called, and counted when it told its
  outcome. A crash, an abort or a lost network leaves it unknown.
- An unknown attempt is made up for once. After the second one the case stays unchecked until the
  code changes.
- On the same checksum runs are only added. A miss is never replaced and a failed flow is not
  started again.
- After a change of the checksum the flow is measured anew. A failure of the older state stays in the
  file, and the gate names it as long as `package.json` has its version. Going back to that state
  brings the failure back.

Other runs of the probe never count, whatever they show.

The checksum is made for one provider and one flow, in parts that the gate names when they differ.
A result goes stale only with a part of its own.

| Part           | What it holds                                                                       | Makes stale                              |
| -------------- | ----------------------------------------------------------------------------------- | ---------------------------------------- |
| `tools`        | tool schemas, descriptions and tool code                                            | every result                             |
| `instructions` | what the model is told                                                              | every result                             |
| `adapters`     | the live adapter code of the provider, with its helpers from the contracts          | that provider                            |
| `defaults`     | the values that a new setup resolves to: model, settings, detection, capabilities   | that provider                            |
| `call`         | what passes speech, typed text and results through a call                           | every result                             |
| `flows`        | the probe code of the flow                                                          | that flow, or all for shared probe code  |
| `connection`   | how the page and the server hold the media connection, with microphone gate and VAD | `interrupt`, `reconnect`, `first-answer` |

The files are written out in [`release-files.ts`](../scripts/release-files.ts), per provider and per
flow. Every change of a listed file counts, also of a comment or a settings label in it. Model lists,
setup texts and the adapter registry are not listed: what they give a call counts as a value in
`defaults`. Prices are in neither. The rest of the web app, the documentation and the HTTP routes are
not part of the checksum.

A test follows the run-time imports of the call, the connection, both adapters and every flow. It
fails for a file that is neither listed nor left out with a reason. It does not follow imports across
packages, apart from what an adapter takes from the contracts. So records of the core store that fill
a state brief, other server wiring and updated dependencies are not covered. `--release` does not
notice such a change and measures no passed flow again. Run its cases with the probe yourself,
which counts for no release.

`--release` runs only from a checkout without uncommitted or untracked files. The result files
themselves do not count, so write reports outside the checkout.

## Before a version

Everything that costs nothing comes first. The paid check is the last step before the tag, so that
no later finding makes it stale.

1. Merge everything that belongs to the version into `main`, with the version number and the
   changelog, and start from a clean checkout.
2. Wait for the full CI. Run `bun scripts/release-gate.ts`. It names what has to run.
3. Rehearse the release workflow. A manual run builds and tests every archive, publishes nothing
   and only warns about the open checks.

   ```sh
   gh workflow run platform-builds.yml -f tag=v<version>
   ```

4. Install the built archive as a new user would, into empty folders, and set up both providers. A
   short call with each costs a few cents. Take the archive of your platform.

   ```sh
   fresh=$(mktemp -d)
   gh run download <run-id> -n ovh-darwin-arm64 -D "$fresh"
   sh install/ovh-installer.sh --archive "$fresh/ovh-darwin-arm64.tar.gz" --prefix "$fresh/prefix"
   "$fresh/prefix/bin/ovh" --home "$fresh/home" --port 7979
   ```

5. Rehearse the probe against the replacement provider. It sends nothing and needs no key.

   ```sh
   bun run build
   bun tests/live/tool-choice-probe.ts --replacement faithful --runs 8 --offer-runs 2 --max-usd 1 --report ../rehearsal.json
   ```

6. Run the paid check, one command for each provider. Both may run at the same time. Set the keys as
   described in the [paid run](tool-choice-probe.md#paid-run). `--target` is the version of
   `package.json`.

   ```sh
   bun tests/live/tool-choice-probe.ts --release --provider gpt-live --target <version> --report ../gpt-live.json
   bun tests/live/tool-choice-probe.ts --release --provider gemini-live --target <version> --report ../gemini-live.json
   ```

7. Commit the files in `tests/live/results/` with a pull request and merge it, also after a failed
   check. Code that changes after the runs makes them stale again.
8. Tag the version. The release workflow stops on any open check.

The command measures what is missing for the provider and nothing else, saves each run and ends with
the lines of the gate for it. It exits with 1 while a check is open. Stopped or broken off, the same
command goes on with the rest. Only one release check of a provider runs at a time on one computer,
in whatever checkout. What was measured is in the result file of the checkout that ran it, so take it
along before you measure in another one.

The transcription can mishear a short spoken number, such as 42. Compare with what the model says it
said before you blame the model.

## Exceptions

A release can go out without one case of one provider, for example for a known open bug. Add it by
hand to the result file of the provider. Leave `input` out for spoken and typed. `version` is the
`version` of `package.json` that the owner accepted it for. With any other version it counts no
longer, and the gate names it as expired.

```json
{
  "provider": "gpt-live",
  "exceptions": [
    { "case": "session-de", "input": "typed", "version": "0.16.0", "reason": "Known open bug." }
  ],
  "results": []
}
```

Every output of the gate shows the exception until it is removed.

## Cost

A check without a miss is 88 runs, 44 per provider, and counts about 1.90 USD. It is a forecast from
the checks of 2026-12-27 and not a measurement. A miss in a tool flow adds 4 runs.

The limits are 5 USD for each version and 20 USD for each calendar month (UTC). Every paid probe
books into one file outside the repository, `$XDG_STATE_HOME/ovh-probe/spend.sqlite` or
`~/.local/state/ovh-probe/spend.sqlite`, which every checkout of this computer shares:

- Before a call its cap is set aside, with the transcriptions of its recordings. A run that does not
  fit is not started. After the run the counted amount replaces it. After a crash it counts in full.
- The month limits every paid run. The version limits the runs that name one: `--target` of the tool
  choice probe, or `OVH_PROBE_TARGET` for the other probes.
- `OVH_PROBE_RELEASE_USD` and `OVH_PROBE_MONTH_USD` change a limit, and `off` switches it off. The
  spend is booked all the same.
- The voice, reasoning, ACP voice, web search and billing probes count no cost. They book their cap.
- The coding agent probe (`test:agent-live`) books 1 USD as an estimate. The agent reports no cost
  and has no cap, so its real cost can pass a limit.
- Runs against a replacement are not booked. Spend on another computer is not seen.

The limit counts an upper bound for each run, told by the cause of what the provider left open:

| Open amount                               | Counted                                                    |
| ----------------------------------------- | ---------------------------------------------------------- |
| GPT-Live reported no final time           | the time since its session opened, at the rate per minute  |
| Gemini Live priced or reported not all    | the adapter's allowance, unclassified tokens dearest       |
| Transcription of a recording              | 0.003 USD for each started minute, each time it is sent    |
| Anything else, such as an unpriced answer | the cap of the run: 0.08 USD, 0.10 interrupted, 0.15 offer |

The allowance of Gemini Live holds the steps that Google reported. It counts only for a call whose
turns all finished within their time limit and without an error. After a turn that was cut off, a
step can be unreported, and the run counts as its cap. A Gemini Live `reconnect` run cuts
an answer off on purpose, so it always counts so.

The gate prints the known cost of the recorded results, which is less than what the limit counted.

## What the check does not show

The check finds plain faults. It is no reliable proof of a hit rate:

| True hit rate of every case      | 0.98  | 0.95 | 0.90 | 0.80 | 0.60 |
| -------------------------------- | ----- | ---- | ---- | ---- | ---- |
| session, own, catalog, none pass | 98 %  | 89 % | 68 % | 31 % | 3 %  |
| offer passes                     | 100 % | 99 % | 94 % | 77 % | 31 % |
| interrupt, reconnect pass        | 100 % | 99 % | 96 % | 84 % | 53 % |
| first-answer passes              | 92 %  | 81 % | 66 % | 41 % | 13 % |

A fault of one input alone often goes unseen: with typed at 0.78 and spoken at 1.00 a tool flow
passes in about 6 of 10 checks. Measure an improvement with more runs of its case, outside the
release check.

## What only a device shows

The probe uses a headless browser with a synthetic voice and no loudspeaker. It does not show:

- echo, noise and the choice of microphone and loudspeaker
- how an interruption sounds, clipped starts and ends, clicks and delay
- a call on a phone: lock screen, app switch, headset, mobile network
- a real voice, accent or dialect

Use the [listening checklist](release-listening-checklist.md) for these.
