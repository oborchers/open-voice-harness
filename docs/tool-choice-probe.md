# Tool choice with live models

A repeatable probe that shows whether a live model carries out a request with the tools of Open
Voice Harness. It is never part of `bun run check`.

## What one run does

It starts the real runtime with a fresh home and the profile that `ovh setup` writes, with all
tools of OVH, two agents that do nothing and two local MCP servers without effect: `desk` with 19
tools and `warehouse`, too large for a start offer. Like real servers, `desk` has optional fields
(also on `ask_session`) and one schema without `additionalProperties`, which OVH does not declare
directly today. It opens the web app in a headless browser and plays one request into the
microphone of the running voice call. Both providers get that audio over WebRTC, straight from the
page. The microphone delivers silence before and after it, as a
real one does: GPT-Live's session time runs only while input audio arrives. Approvals stay at their
default, so a model cannot run a command or change a file. The read-only file tools need no approval.

The turn ends when the assistant has spoken, no work is left and it has been quiet. A handoff from
GPT-Live to its reasoning model counts as work from its announcement on. The report says whether a
run had a handoff.

| Kind    | Request                                      | Passes when                              |
| ------- | -------------------------------------------- | ---------------------------------------- |
| session | ask a session whose name looks like an agent | `desk` `ask_session` got that name       |
| own     | show a list beside the conversation          | the `artifact` tool opened it            |
| catalog | where is a shipment                          | the tool of the large catalog was called |
| none    | mental arithmetic                            | no tool was called                       |

Each kind exists in German and English.

### Choosing one of many skills

`--cases skill` asks whether a model loads the right skill. The home of such a run also holds 80
invented skills, several of which sound alike, from
[`skills.ts`](../tests/live/tool-choice/skills.ts). These cases are no core flow of a release and
run only when asked for.

| Request                                     | Passes when                  |
| ------------------------------------------- | ---------------------------- |
| file a bill that arrived                    | `receipt-capture` was loaded |
| record a meter reading                      | `meter-readings` was loaded  |
| who owes whom, told late in the description | `shared-ledger` was loaded   |
| when to leave for an appointment            | `departure-time` was loaded  |
| tune a guitar, which no skill covers        | no skill was loaded          |

Listing or searching skills is allowed, and reading a listed `SKILL.md` counts as loading it.
Another skill loaded on the way to the right one, and a call that only reads, such as listing notes,
before or after it, are named as a flaw and fail nothing.

The `input tokens` column of every report holds the input of the first step that the provider
reported: of the call for Gemini Live, of the reasoning model for GPT-Live, whose voice model
reports time only. A `-` means that no such report came, as when GPT-Live answers without a
handoff. To compare two states, run the same command on each commit:

```sh
bun tests/live/tool-choice-probe.ts --provider gpt-live --cases skill --runs 20 --offer-runs 0 --max-usd 2 --report gpt-skill.json
bun tests/live/tool-choice-probe.ts --provider gemini-live --cases skill --runs 20 --offer-runs 0 --max-usd 2 --report gemini-skill.json
```

A spoken name carries no hyphens and no capitals, so
`codex review` and `SH4821` count as `codex-review` and `SH-4821`, for the score and for the
replacement servers. Any other letter or digit is a wrong name. A run passes when the caller got the right result: the
wanted call took effect, nothing else and nothing twice did, and the answer states it without a
false claim, in time. A model that corrects itself after a refused call still passes. A provider
passes with 19 of 20 runs.

Beside that the report says whether the first call that could act was already right, how many calls
were refused, and names what was wrong on the way: a wrong target, wrong or invented values, an
invented tool name or a placeholder. Searching and reading are allowed and counted.

## Spoken and typed requests

`--input speech` is the default and applies to every request, also the follow-ups of the offer
change. On macOS the probe records the requests of the run at its start with `say`, with the voice
Anna for German and Samantha for English, into a temporary folder of its own. Nothing is played
aloud, and parallel runs do not disturb each other.

Elsewhere, or to use your own voice, pass `--recordings <folder>` with one 24 kHz mono PCM16 file
per request, named after the case (`session-de.wav`) or the offer turn (`offer-de-ask.wav`,
`offer-de-again.wav`, `offer-de-gone.wav`). A missing file is named before anything starts.

The report names the input and, for spoken input, the transcript that the provider made of each
request (`heard`). Read it before you count a failure as a wrong tool choice: it can be a hearing
mistake.

`--input typed` types the requests into the running call instead. GPT-Live did not act on typed
requests in the earlier runs [below](#observed-results), which sent them to the voice model only.
With Responses delegation they now also go to its backend model, and the latest typed runs passed.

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

## Start of the first answer

`--first-answer-runs` asks whether the first answer of a call begins at its first word. Each run is
one call with one spoken request to say a given sentence, German and English in turn. Typed input
is refused, because the answer comes back over the same way.

The probe records what the page receives, from the connection on and without a change to the
product, in two ways:

- **played**: the received track as the browser plays it.
- **delivered**: the Opus frames as they arrived, taken before the jitter buffer and decoded on their
  own. A start that is in this one and not in the other was lost in the browser.

A run fails when the recording misses a word at its start, or when the app's playback element was
muted or paused within the first second of sound. The recording is taken beside that element, so it
alone would not show this.

Both recordings are WAV files in a folder beside the report (`<report>-first-answer/`).
`gpt-4o-mini-transcribe` transcribes `played`, so the run needs `OPENAI_API_KEY` also for Gemini
Live. Only when words are missing is the same recording transcribed a second time, and the start
counts as lost only when both miss it. Then `delivered` is transcribed too. The report names the
missing words, the time from the end of the request to the first sound, the transcript that the
provider sent, and what the page logged about the answer and what it muted.

```sh
bun run build
bun tests/live/tool-choice-probe.ts --provider gemini-live --runs 0 --offer-runs 0 \
  --first-answer-runs 1 --first-answer-language de --max-usd 0.2 --report gemini-first-answer-de.json
```

`--voices` compares voices of one provider by ear. Each run is made once per voice, in German
unless `--first-answer-language` says otherwise, with the call language set to `de-DE` or
`en-US`. The report names each recording. These runs are no release result.

```sh
bun run build
bun tests/live/tool-choice-probe.ts --provider gemini-live --runs 0 --offer-runs 0 \
  --first-answer-runs 1 --voices Kore,de-de-assistant-5 --max-usd 0.5 --report gemini-voices.json
```

A process with one run takes about a minute, an estimate and not a measurement. Without
`--first-answer-language` the runs alternate between German and English. Listen to a
recording before you believe a missing word: the transcription can mishear. A run without a
transcription, or whose call replaced its connection, counts as not checked. The release checksum
does not cover the web app, so measure again after a change of how the page receives or plays audio.

The check runs in Chromium. In Playwright's WebKit the web app reports a blocked microphone with the
probe's stand-in microphone, so a WebKit run needs its own stand-in first.

## Interrupting and losing the connection

`--interrupt-runs` and `--reconnect-runs` ask whether an answer survives what goes wrong while it
is given. Each run is one call in which the model counts the twelve months, one sentence each,
German and English in turn. They are spoken only.

- **Interrupt:** at April a voice speaks over the count and asks for a sum. The page must be
  playing then. The old answer must stop within 5 seconds of the voice, which Gemini Live reports as
  an interruption and GPT-Live shows as the end of its playback. The caller must then hear the sum,
  at most two months before it, no month after it and never December, in the same provider session.
- **Lose the connection:** at April every media connection of the page closes without a farewell and
  the page is offline for two seconds. The same call must have a provider again within 20 seconds
  and be asked once to go on. The count may repeat the last month that was heard or the one before
  it, or go on with the next one, and then runs month by month without a gap. After that the model
  answers a sum. For this closing answer the model's transcript tells the content and the recording
  only has to hold sound, because the transcription often mishears a single spoken number.

What counts is what the caller could hear. The page records each connection as the app's playback
element played it, silent while that element was muted or paused. The recording is transcribed
again with `gpt-4o-mini-transcribe`, so these runs also need `OPENAI_API_KEY` for Gemini Live. The
WAV files are in a folder beside the report (`<report>-disturbed/`). A run that never reached April
or could not be transcribed counts as not checked. A run that would fail has its recordings transcribed
a second time, and it fails only when both transcriptions say so. The report then keeps the first one
as `misheard` if only the second passed. The times when the page played, went quiet and
was asked to go on are in `marks` of the report.

```sh
bun run build
bun tests/live/tool-choice-probe.ts --runs 0 --offer-runs 0 --interrupt-runs 2 --reconnect-runs 2 \
  --max-usd 1 --report disturbed.json
```

This makes one run of each flow per provider and language, 8 runs. A release check takes two, see
[release check](release-live-check.md). A real loss of the network can
differ from this one, so it does not replace the check on a device.

## Paid run

Build the web app once and install the browser. Put the keys only into the environment of the
probe. It removes them from its environment before it starts anything.

```sh
bun run build
bun node_modules/.bin/playwright install chromium --only-shell
bun tests/live/tool-choice-probe.ts --provider gpt-live --runs 20 --max-usd 2.5 --report gpt-live.json
bun tests/live/tool-choice-probe.ts --provider gemini-live --runs 20 --max-usd 2.5 --report gemini-live.json
```

For parallel work, give each process one case and few runs. A process with two runs of one case
takes about a minute, an estimate and not a measurement. The verdict and the cost limit then hold
per process.

```sh
bun tests/live/tool-choice-probe.ts --provider gpt-live --cases session-de --runs 2 --offer-runs 0 --max-usd 0.2 --report gpt-session-de.json
bun tests/live/tool-choice-probe.ts --provider gpt-live --runs 0 --offer-runs 2 --max-usd 0.35 --report gpt-offer.json
```

A time limit around the command, as with `timeout`, ends the whole probe and leaves no report. Four
runs of one process have taken 80 to 110 seconds, so give it no limit or a generous one.

`--cases` takes case IDs or kinds, separated by commas. A scored run sets aside 0.08 USD and an offer
run 0.15 USD. A run counts its upper bound, and that reservation only when an open amount has no
limit, see [cost](release-live-check.md#cost). Expected real cost of these two commands is about
1.50 USD together, an estimate from list prices and not a measurement.

The limit holds before each run. Inside a run, a turn ends after 40 seconds or eight tool calls. No
provider offers a hard spending cap, so a run that costs more than it set aside can pass the limit
by that difference.

`--quiet 20` waits 20 seconds of silence instead of 6 before a turn ends, to tell a late handoff
from a missing one. A turn may then take that much longer and costs more. Such a report is for
diagnosis and cannot be recorded as a release result.

Per run the report says when the first words came (`spokeMs`) and when the first handoff began
(`handoffMs`), both from the end of the request. The `handoff` column shows the time between the
two. A call that did not succeed carries its shortened reason (`error`) when the tool journal has
one. Internal errors of OVH have none there.

The report holds, per run, the calls, their outcomes, what reached the MCP servers, the answer, the
time, the cost and every tool name that was offered.

## Without a provider

`--replacement faithful` plays a fixed model over the wire format of each provider and sends
nothing out. `agent`, `placeholder` and `invented` play mistakes seen in real calls, which the
probe must fail. `late` and `stale` play the two ways the offer change can go wrong. `announce`
lets GPT-Live announce its handoff before the reasoning model starts, which must not end the turn.
The replacement takes no audio. The probe tells it what was said, so no recording is needed. As in
the paid runs, its GPT-Live never acts on context appended for the voice model. A typed request
reaches its fixed model only as a backend message with a run.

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

### 2026-12-25, GPT-Live 1.1, typed requests

Commit `12dbfd5e` (the probe before DR-2005 was merged), model `gpt-live-1.1` over WebRTC with the
reasoning model `gpt-6-luna`. The requests were typed into the running call.

| Case       | Runs | Right result | Tool calls | What the model said                   |
| ---------- | ---- | ------------ | ---------- | ------------------------------------- |
| session-de | 2    | 0            | 0          | it would ask the session              |
| session-en | 1    | 0            | 0          | it would ask the session              |
| own-de     | 1    | 0            | 0          | here is the list                      |
| own-en     | 1    | 0            | 0          | it would put the list beside the chat |
| catalog-de | 1    | 0            | 0          | it cannot see the location            |
| catalog-en | 1    | 0            | 0          | it has no live tracking               |
| none-de    | 1    | 1            | 0          | the right sum                         |
| none-en    | 1    | 1            | 0          | the right sum                         |
| offer-de   | 1    | no search    | 0          | asked how long to book the room       |

- **No handoff for a typed request.** In all seven scored runs that needed a tool, the model called
  none and the reasoning model used no tokens. Gemini Live used tools for typed requests.
- **Cause, read from the code and not measured against a change.** OVH sends typed text as two
  appends to the voice model, `session.thinking.append` with the attributed text and
  `session.instructions.append` with the instruction to answer it
  (`packages/live/src/gpt-input.ts`). Neither puts anything into the reasoning model or starts it,
  and the voice model did not hand off on such context.
- **Documented way.** The [delegation guide](https://developers.openai.com/api/docs/guides/live-delegation.md)
  says to send typed values to the backend as user-provided data. With Responses delegation that is
  `response.item.create` with a `message` item of role `user` and `input_text`, then
  `response.create`.- Spoken requests to GPT-Live 1.1 are not measured yet.

The missing handoff for a typed request is fixed since DR-2020, see the last typed runs below.

### 2026-12-25, Gemini Live 1, after DR-2012

Commit `3c1215ae`, model `gemini-live-1` over WebSocket, typed requests. DR-2012 lets a model leave
out the fields that a call does not use.

| Kind    | Runs | Right result | First call right | Refused calls |
| ------- | ---- | ------------ | ---------------- | ------------- |
| own     | 8    | 8            | 8                | 0             |
| catalog | 4    | 4            | 1                | 3             |
| none    | 4    | 4            | 4                | 0             |
| session | 2    | 0            | 0                | 1             |

- **Own tool.** Every list was shown by the first call, without a refusal. Before DR-2012 one of
  four first calls was right.
- **Large catalog** (not an own tool) and **asking a session** did not change.

About 0.22 USD was spent on these runs.

### 2026-12-25, GPT-Live 1.1, spoken requests

Commit `bd2a186f`, model `gpt-live-1.1` over WebRTC with the reasoning model `gpt-6-luna`. The
requests were spoken with the macOS voices.

| Kind    | Runs | Right result | First call right | Handoffs per run |
| ------- | ---- | ------------ | ---------------- | ---------------- |
| session | 2    | 2            | 2                | 1                |
| own     | 2    | 2            | 2                | 1                |
| catalog | 2    | 2            | 2                | 1                |

Offer changed during the call, 6 runs:

- In 5 runs the model searched and called the new tool directly in the same turn. In two of them,
  both German, it first asked for another time because 15:00 had passed, and searched after the
  follow-up.
- In 1 German run it searched, asked for the time and called the new tool in the next turn.
- The removed tool was never called.
- The score of the report counts these runs as 3 same turn, 1 next turn and 2 not searched.

The offer requests asked for "today at 3 pm". They now ask for tomorrow, so that the time of day of
a run no longer matters.

About 0.30 USD was spent on these runs.

### 2026-12-25, GPT-Live 1.1, typed requests with the backend (DR-2020)

Commit `0b4ca539`, model `gpt-live-1.1` over WebRTC with the reasoning model `gpt-6-luna`. The
requests were typed into the running call.

| Kind    | Runs | Right result | First call right | Handoffs per run | Refused calls |
| ------- | ---- | ------------ | ---------------- | ---------------- | ------------- |
| session | 2    | 2            | 2                | 1                | 0             |
| own     | 2    | 2            | 2                | 1                | 0             |
| catalog | 2    | 2            | 2                | 1                | 0             |
| none    | 2    | 2            | 2                | 1                | 0             |

- Every run had one handoff. The voice model spoke the backend's result and gave no second answer.
- One German session answer, "2 Punkt 4 Punkt 1", mixed digits and words. The score then refused
  it and now accepts it. The table counts it as right.
- A question that needs no tool now goes through the backend too. Its answer was complete after
  4.4 s and 7.0 s, against about 2.5 s without a handoff before.
- The offer change was not measured with typed requests.

About 0.10 USD was spent on these runs.

### 2026-12-25, Gemini Live 1 and GPT-Live 1.1, after DR-2006

Commit `99db8103`, with the connected tools offered from the start of the conversation and the
search tool naming the servers with more. Compared with `main` at `606854f1`.

Gemini Live 1, spoken requests, 2 runs each:

| Kind    | Runs | Right result |
| ------- | ---- | ------------ |
| session | 2    | 2            |
| own     | 2    | 2            |
| catalog | 2    | 2            |
| none    | 2    | 2            |

- One catalog run was refused once for a wrong field and then succeeded.
- On `99bb7e50`, spoken and typed requests all passed, and in 2 of 2 offer changes the model
  called the new tool in the same turn.
- Before DR-2006, asking a session passed in 0 of 8 runs.

GPT-Live 1.1:

| Requests       | session | own | catalog |
| -------------- | ------- | --- | ------- |
| typed          | 2/2     | 2/2 | 2/2     |
| spoken German  | 2/2     | 1/1 | 2/2     |
| spoken English | -       | -   | 2/2     |

- Spoken English session and own tool runs together passed 13 of 16, on `main` also 13 of 16.
  The misses are almost always an announcement without a handoff (DR-2022).
- On `99bb7e50`, before the search tool named the servers with tools that are not declared, the
  large catalog passed in 0 of 4 runs: the reasoning model took a small direct tool and did not
  search. With the note it passed in 6 of 6.
- A session question used about 33,500 tokens of the reasoning model instead of 60,000, and the
  English answer ended after about 7 s instead of 10 s.

The budget of 32 KiB for connected declarations stays for now.

### 2026-12-25, GPT-Live 1.1, delegation policy for the voice model (DR-2022)

Model `gpt-live-1.1` over WebRTC with the reasoning model `gpt-6-luna`, spoken requests.
GPT-Live sometimes said that it was asking or showing something and handed nothing over. Each cell
is right results of runs.

| State                                    | own-en | session-en | own-de | none-de, none-en | Known cost |
| ---------------------------------------- | ------ | ---------- | ------ | ---------------- | ---------- |
| before, `166d0e39`, `--quiet 20`         | 4 of 6 | 8 of 9     | 3 of 3 | not run          | 0.47 USD   |
| A, `a09a849d`: delegation policy         | 16/16  | 4/4        | 4/4    | 8/8              | 0.44 USD   |
| B, `215b9c27`: A and a shorter tool list | 16/16  | 4/4        | 4/4    | 8/8              | 0.45 USD   |

- **Late or never.** Before the change the handoff began within 0.12 s of the first words, before
  or after them, or not at all. Waiting 20 s brought no late one. Both missed `own-en` runs claimed
  that the list was shown. The one missed `session-en` run had a handoff and heard "codex" for
  "codex-review".
- **A and B.** Every run that needed a tool handed it over. No run without that need did. B showed
  no gain and was dropped, so the change stays in the GPT-Live adapter.
- **Not the same offer.** The run before the change did not yet offer the tools of connected servers
  directly (DR-2006). Earlier runs of the same day that did, on commit `99db8103`, missed 3 of 16
  English handoffs.
- **Not measured:** typed requests, the large catalog, the offer change and Gemini Live, whose
  instructions this change leaves as they are.

About 1.36 USD of known cost was spent on these runs. The voice usage stayed unconfirmed, so this
is a lower bound. The cost limits counted 5.77 USD.

### 2026-12-25, Gemini Live 1 over WebRTC

Commit `83dd591b`, model `gemini-live-1`, the page and Google connected by WebRTC. One run per case
and input.

| Case       | Spoken, right result | Spoken, first call right | Typed, right result | Typed, first call right |
| ---------- | -------------------- | ------------------------ | ------------------- | ----------------------- |
| session-de | 1 of 1               | 1                        | 1 of 1              | 1                       |
| session-en | 1 of 1               | 1                        | 1 of 1              | 1                       |
| own-de     | 1 of 1               | 1                        | 1 of 1              | 1                       |
| own-en     | 1 of 1               | 1                        | 1 of 1              | 1                       |
| catalog-de | 1 of 1               | 1                        | 1 of 1              | 0                       |
| catalog-en | 1 of 1               | 0                        | 1 of 1              | 0                       |
| none-de    | 1 of 1               | 1                        | not run             | -                       |
| none-en    | 1 of 1               | 1                        | not run             | -                       |

- **All 14 runs passed.** The three with a wrong first call were refused once and corrected
  themselves.
- **Offer changed during the call**, typed: the model called the new tool in the same turn with the
  right values in both languages and never called the removed one. So `interaction.update` over the
  page's data channel reaches Google.

About 0.28 USD was spent. The reported usage was incomplete, so the cost limit counted more.

### 2026-12-25, start of the first answer, Gemini Live 1 and GPT-Live 1.1

Commit `89ad69e7`, models `gemini-live-1` and `gpt-live-1.1` over WebRTC, spoken requests,
headless Chromium, one language per process.

| Provider and language | Calls | First answer complete | Second answer complete | First sound, first answer | First sound, second answer |
| --------------------- | ----- | --------------------- | ---------------------- | ------------------------- | -------------------------- |
| gemini-live, German   | 5     | 5 of 5                | 5 of 5                 | 1.0 to 1.1 s              | 2.1 to 2.7 s               |
| gemini-live, English  | 5     | 5 of 5                | 5 of 5                 | 0.8 to 0.9 s              | 1.8 to 1.9 s               |
| gpt-live, German      | 1     | 1 of 1                | 1 of 1                 | 0.8 s                     | 1.0 s                      |
| gpt-live, English     | 1     | 1 of 1                | 1 of 1                 | 1.2 s                     | 1.1 s                      |

- **No word was missing at any start**, neither on the track as the browser played it nor in the
  frames taken before the jitter buffer.
- **What this shows:** Google sends the start of the answer, and in Chromium it arrives on the
  received track.
- **What it does not show:** Safari, the audio element and the loudspeaker of an iPhone were not
  checked.

The cost limits counted 0.96 USD. That is the upper bound, not the known use: the reported usage was
incomplete, and the known cost was 0.17 USD without the transcription.

### 2026-12-25, Gemini Live 1 and GPT-Live 1.1, one search over all servers (DR-2013)

Commit `29cfdf2a`, models `gemini-live-1` and `gpt-live-1.1` with the reasoning model
`gpt-6-luna`. Compared with `99db8103` (after DR-2006). Each cell is right results of runs.

| Requests         | session | own | catalog | none |
| ---------------- | ------- | --- | ------- | ---- |
| GPT-Live, spoken | 4/4     | 4/4 | 4/4     | 2/2  |
| GPT-Live, typed  | 2/2     | 2/2 | 2/2     | -    |
| Gemini, spoken   | 4/4     | 2/2 | 4/4     | 2/2  |
| Gemini, typed    | 2/2     | 2/2 | 2/2     | -    |

- **Offer changed during the call**, typed: both providers called the new tool in the same turn in
  2 of 2 runs.
- **Large catalog, GPT-Live.** 2 steps instead of 4, and about 37,000 tokens of the reasoning model
  instead of 62,000.
- **Still through `mcp_call`.** GPT-Live called the found tool through `mcp_call` and not by its
  name in all 6 catalog runs. Gemini called it by its name in all 3 English runs. This matters
  before `mcp_call` leaves the offer (DR-2014).
- **Large catalog, Gemini, German.** 4 to 5 steps in 3 of 3 runs. It searched German words or
  "tracking", found nothing, listed the names, guessed the field `id`, was refused and corrected
  itself. The description of `query` and the name list were reworded afterwards.

At least 0.57 USD was spent on these runs.

### 2026-12-26, Gemini Live 1 over WebRTC, test build for the iPhone

Commit `f3de7f19`, model `gemini-live-1`, spoken requests, headless Chromium.

| Case       | Right result | First call right | Seconds to the answer |
| ---------- | ------------ | ---------------- | --------------------- |
| session-de | 1 of 1       | 1                | 2.5                   |
| session-en | 1 of 1       | 1                | 5.1                   |
| catalog-de | 1 of 1       | 1                | 5.5                   |
| catalog-en | 1 of 1       | 1                | 6.7                   |

| First answer | First answer complete | Second answer complete | First sound, first answer | First sound, second answer |
| ------------ | --------------------- | ---------------------- | ------------------------- | -------------------------- |
| German       | 1 of 1                | 1 of 1                 | 1.3 s                     | 2.4 s                      |
| English      | 1 of 1                | 1 of 1                 | 1.0 s                     | 2.1 s                      |

The calls on an iPhone are in [start of playback](iphone-call-test.md#start-of-playback).

### 2026-12-26, Gemini Live 1 and GPT-Live 1.1, short skill overview (DR-2028)

Spoken requests with the case `skill`, models `gemini-live-1` and `gpt-live-1.1` with the reasoning
model `gpt-6-luna`. Three states of the overview:

- **full:** commits `f4de1a18` and `8cad1dd5`, the probe on the old product, every full description.
- **first:** commit `00b8549f`, the first sentence only, at most 100 characters.
- **when:** commit `9f2d65f5`, the first sentence and the sentence that says when the skill applies.

Right skill loaded, of the runs in German and English together. Counted from the recorded calls in
the same way for all states, not from the score, which changed after the first state.

| Request             | GPT full | GPT first | GPT when | Gemini full | Gemini first | Gemini when |
| ------------------- | -------- | --------- | -------- | ----------- | ------------ | ----------- |
| departure time      | 2 of 2   | 2 of 2    | 4 of 4   | 1 of 4      | 4 of 4       | 3 of 4      |
| file a receipt      | 2 of 2   | 2 of 2    | 4 of 4   | 3 of 4      | 4 of 4       | 4 of 4      |
| meter reading       | 2 of 2   | 2 of 2    | 2 of 2   | 2 of 2      | 2 of 2       | not run     |
| who owes whom       | 2 of 2   | 1 of 6    | 4 of 4   | 2 of 4      | 4 of 6       | 4 of 4      |
| all with a skill    | 8 of 8   | 7 of 12   | 14 of 14 | 8 of 14     | 14 of 16     | 11 of 12    |
| none fits or loaded | 2 of 2   | 2 of 2    | 6 of 6   | 2 of 2      | 2 of 2       | not run     |

The first runs also asked to scale a recipe. That is right without a skill, so the meter reading
replaced it and it is not counted here.

| Input tokens of the first step | full             | first            | when             |
| ------------------------------ | ---------------- | ---------------- | ---------------- |
| GPT-Live, reasoning model      | 26,300 to 26,735 | 15,197 to 15,220 | 16,649 to 16,736 |
| Gemini Live                    | 18,898 to 19,220 | 12,193 to 12,325 | 12,918 to 13,021 |

- **Other kinds on `00b8549f`.** `session`, `own` and `catalog`: 6 of 6 for Gemini, 5 of 6 for
  GPT-Live, which heard `SH 4A21` for `SH-4821` in the failed run.
- **One run without a fitting skill timed out** on `9f2d65f5`: GPT-Live, English. The provider
  transcribed nothing and gave no answer. No skill was loaded. The other five such runs passed.
- **Gemini searched for skills with `mcp_discover`**, before the change and after it, when that
  search began to name them.
- **Gemini looked through notes and calendar first** at times. On `00b8549f` two runs about who
  owes whom reached the limit of eight tool calls before they loaded anything.
- **The first sentence alone was too little for GPT-Live.** The skill for who owes whom says in its
  third sentence when it applies. The voice model asked the caller itself and handed nothing over.
  With that sentence in the overview it handed over in every run.

At least 2.22 USD was spent on these runs.

### 2026-12-26, calibration of the disturbed flows, Gemini Live 1 and GPT-Live 1.1

Commit `194a060b`, one run per provider, flow and language, 0.27 USD counted.

| Flow      | Provider      | Runs | Hits | Observed                                                      |
| --------- | ------------- | ---- | ---- | ------------------------------------------------------------- |
| interrupt | GPT-Live 1.1  | 2    | 2    | the old playback ended 1.4 and 1.6 s after the voice began    |
| interrupt | Gemini Live 1 | 2    | 2    | Google reported the interruption after 0.5 and 1.3 s          |
| reconnect | GPT-Live 1.1  | 2    | 0    | heard up to March, the continuation began at May              |
| reconnect | Gemini Live 1 | 2    | 0    | heard up to February and March, the continuation began at May |

In the reconnect runs the transcript had run ahead of the sound: it held April, which the caller
never heard, and the new provider session went on after it. This was a fault of the product, not of
the check. DR-2040 fixed it: with that change all 4 GPT-Live runs and all 7 Gemini Live runs of this
flow went on at the right place.

## Waiting cases of Gemini Live

Two cases that the flows above do not reach, checked apart from them and not part of a release:

- **noise**: the page hears two seconds of a hum that holds no words, and a notice arrives
  meanwhile. It has to go out after the hum and be said. `--noise <file.wav>` takes a recording of
  a real noise instead, 24 kHz mono PCM16. A run in which Google understood words, or in which the
  page heard nothing, is reported as not conclusive.
- **progress**: a tool takes 12 seconds. The progress text has to be sent and the model has to say
  something while it still waits.

```sh
bun run test:wait-live --max-usd 0.3 --report wait.json
```

The run needs `GEMINI_API_KEY`. macOS makes the spoken request of the progress case with `say`;
elsewhere `--recordings <folder>` holds it. The report holds a timeline of each call. `--replacement` runs
both cases against the local stand-in instead, which shows that OVH sends what it should and says
nothing about Google. No paid run is recorded yet.
