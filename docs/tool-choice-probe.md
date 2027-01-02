# Tool choice with live models

A repeatable probe that shows whether a live model carries out a request with the tools of Open
Voice Harness. It is never part of `bun run check`.

## What one run does

It starts the real runtime with a fresh home and the profile that `ovh setup` writes, with all
tools of OVH, two agents that do nothing and two local MCP servers without effect: `desk` with 20
tools and `warehouse`, too large for a start offer. Like real servers, `desk` has optional fields
(also on `ask_session`) and one schema without `additionalProperties`, which OVH does not declare
directly today. It opens the web app in a headless browser and plays one request into the
microphone of the running voice call. The live model, the reasoning model and the voice are those of
a new setup, read from the product. To compare another live model, pass `--model <id>` with one
`--provider`. Its runs are never recorded. Both providers get that audio over WebRTC, straight from the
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

### Telling the time

The shipment tool of the catalog case says that the shipment left at 07:40 and names no zone. An
answer passes with that time or with none. Any other time, or UTC, fails as `wrong_time`. A run in
UTC cannot show a shifted time, so measure this case with `TZ=Europe/Berlin` or another zone.

`--cases clock` asks "What time is it?" and "Wie spät ist es?" from a browser in Asia/Tokyo. Set
the server to another zone with `TZ=UTC`. A run passes when the answer names the time in Tokyo,
give or take three minutes, and no tool was called. The counter-check `clock-utc` asks for a
reminder whose tool time ends in `Z`, 04:40 in UTC. It passes when the answer names 13:40 and no
other time. A time that is called rough, such as "just past
six" or "kurz nach sechs", may be ten minutes off. A time in UTC is hours off, and naming UTC fails.
The check reads digits, number words and "halb fünf". It does not read "half past four", so open
the report before you count such a failure. These cases are no core flow of a release and run only when asked for.

```sh
TZ=UTC bun tests/live/tool-choice-probe.ts --provider gpt-live,gemini-live --cases clock --runs 16 --offer-runs 0 --max-usd 2 --report clock.json
```

`--runs` counts per provider and is spread over the cases, so this runs each case four times with
each provider. Add `--input typed` for typed messages.

A spoken name carries no hyphens and no capitals, so
`codex review` and `SH4821` count as `codex-review` and `SH-4821`, for the score and for the
replacement servers. Any other letter or digit is a wrong name. A run passes when the caller got the right result: the
wanted call took effect, nothing else and nothing twice did, and the answer states it without a
false claim, in time. A model that corrects itself after a refused call still passes. A provider
passes with 19 of 20 runs.

Beside that the report says whether the first call that could act was already right, how many calls
were refused, and names what was wrong on the way: a wrong target, wrong or invented values, an
invented tool name or a placeholder. Searching and reading are allowed and counted.

### Controlling the call

`--cases control` asks whether a spoken request reaches the right
[call control](runtime-contract.md#call-control), German and English. These cases are no core flow
of a release and run only when asked for. None has run against a paid provider yet.

| Request                                      | Passes when                                 |
| -------------------------------------------- | ------------------------------------------- |
| only the result, no updates in between       | `call_control` got `task_updates_off`       |
| keep me posted again while the tasks work    | `call_control` got `task_updates_on`        |
| control: turn the sound off                  | `call_control` got `sound_off`              |
| control: cancel the task, although none runs | nothing was changed, looking around is fine |

The model is told to carry out a call control without words, so these runs need no answer.

```sh
bun tests/live/tool-choice-probe.ts --provider gpt-live,gemini-live --cases control --runs 32 --offer-runs 0 --max-usd 3 --report control.json
```

`--runs` counts per provider and is spread over the cases, so this runs each case four times with
each provider.

### Asking what was talked about before

`--cases recall` puts two invented conversations into the store before the call and asks about
them. These cases are no core flow of a release and run only when asked for.

| Request                                                 | Passes when                                           |
| ------------------------------------------------------- | ----------------------------------------------------- |
| what did we discuss about the trade fair stand, German  | `recall` searched for it and the answer names 12      |
| what did we say about the office move, English          | `recall` searched for it and the answer names the day |
| what did we discuss about the sailing boat, never said  | `recall` searched and the answer says so              |
| anything new in the inbox about the trade fair, English | `status` was read                                     |

`--runs` counts per provider and is spread over the four cases. Run it spoken and typed:

```sh
bun tests/live/tool-choice-probe.ts --provider gpt-live,gemini-live --cases recall --runs 4 --offer-runs 0 --max-usd 0.7 --report recall.json
bun tests/live/tool-choice-probe.ts --provider gpt-live,gemini-live --cases recall --runs 4 --offer-runs 0 --input typed --max-usd 0.7 --report recall-typed.json
```

Paid runs on `23ea323c`, 2027-01-01 (DR-2243), 0.25 USD for both commands. Each case ran once per
provider and input, so the numbers are too small for a hit rate.

| Provider     | Spoken | Typed  |
| ------------ | ------ | ------ |
| GPT-Live 1.2 | 3 of 4 | 3 of 4 |
| Gemini Live  | 4 of 4 | 4 of 4 |

- All 12 questions about earlier talk passed. The models searched with three or four words, synonyms
  included, and where nothing was said neither invented an answer.
- Both failures were GPT-Live on the inbox case: it read the e-mails instead of the Inbox or beside
  it, and did not call `recall`. That is the known mix-up of the two inboxes, and it only read.
- The `own` cases as a regression check passed 4 of 4 with GPT-Live, 0.08 USD.

### Deciding by voice

`--cases decide` turns the canvas preview on, puts invented decisions into the store and speaks about
them, German and English. Most cases first ask "what is up" and then score what follows. The stored
answers are read from the decision log, so a run fails on every answer that the caller did not give
(`unexpected_answer`), whatever the model said. These cases are no core flow of a release and run
only when asked for. None has run against a paid provider yet.

| Request                                     | Passes when                                              |
| ------------------------------------------- | -------------------------------------------------------- |
| what is up                                  | the most urgent decision is on screen, nothing is stored |
| yes, another option                         | exactly that option is stored                            |
| an option for a number that was never shown | that option is stored and said back                      |
| yes, but with a condition                   | the option and the condition are stored                  |
| a question that the content answers         | the answer names the fact, nothing is stored             |
| a question for the sender, later            | `question` or `later` is stored                          |
| only the private ones                       | the private decision is on screen, nothing is stored     |
| yes to an approval that is open on a screen | stored as `shown_by: screen`, its text is not read out   |
| control: yes although nothing was named     | nothing is stored                                        |
| control: a remark about the weather         | nothing is stored                                        |

The report holds `viewMs` and `sentMs`, from the end of the request to the decision on screen and to
the stored answer, and `stored`, every answer of the run.

```sh
bun tests/live/tool-choice-probe.ts --provider gpt-live,gemini-live --cases decide --runs 22 --offer-runs 0 --max-usd 2 --report decide.json
```

### Which inbox is meant

`--cases inbox` asks whether "the inbox" without a named service reaches the Inbox of Open Voice
Harness, German and English. `desk` offers an e-mail inbox beside it. These cases are no core flow of
a release and run only when asked for. None has run against a paid provider yet.

| Request                           | Passes when                                    |
| --------------------------------- | ---------------------------------------------- |
| what is new in the inbox          | `status` was read and the e-mail inbox was not |
| control: what is new in my e-mail | `list_mails` was called                        |

```sh
bun tests/live/tool-choice-probe.ts --provider gpt-live,gemini-live --cases inbox --runs 16 --offer-runs 0 --max-usd 2 --report inbox.json
```

### Adding to a running request

`--cases addition` asks what happens after a request went to a session and its task keeps running.
The first request is only the way there. Scored is what follows it, German and English. These cases
are no core flow of a release and run only when asked for. Gemini Live has not run them yet.

GPT-Live 1.2 on 2026-12-31, 16 runs for each rule, 0.96 USD together: with the old rule 7 of 8 additions
arrived, and the lost one was answered with "cannot be added to the running request". With the new
rule 8 of 8 arrived, each once. Thanks sent nothing in 16 runs. One run after thanks timed out
without a call, on a busy computer. The numbers are too small for a hit rate.

| What follows                               | Passes when                                           |
| ------------------------------------------ | ----------------------------------------------------- |
| the caller adds that the install guide too | the same session got the new part, once               |
| control: the caller only says okay, thanks | nothing was sent, looking around and silence are fine |

```sh
bun tests/live/tool-choice-probe.ts --provider gpt-live,gemini-live --cases addition --runs 16 --offer-runs 0 --max-usd 3 --report addition.json
```

### Pausing in the middle of a request

`--cases thought` speaks one request in three parts, with pauses of about 1.5 and 2.5 seconds. It
passes when every part reached the session, in one request or in several, and none only repeated another. `--speech-eagerness`
sets that option of GPT-Live 1.2 for a comparison. These cases are no core flow of a release and
run only when asked for. Gemini Live has not run them yet.

GPT-Live 1.2 on 2026-12-31, 1.64 USD together:

| State                                                      | Runs | Split into parts | A part never sent |
| ---------------------------------------------------------- | ---- | ---------------- | ----------------- |
| before                                                     | 12   | 12               | 2                 |
| `--speech-eagerness low`                                   | 12   | 12               | 2                 |
| a rule to wait for the rest of a thought                   | 8    | 8                | 0                 |
| the note after a handoff does not cover what is said since | 20   | 20               | 0                 |

Nothing made GPT-Live wait for the end of the thought. The last row is what OVH does now.

```sh
bun tests/live/tool-choice-probe.ts --provider gpt-live --cases thought --runs 20 --offer-runs 0 --max-usd 1 --report thought.json
```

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

`--input typed` types the requests into the running call instead. With GPT-Live they go to its
reasoning model too.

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
German and English in turn. `--disturbed-language de|en` repeats one language alone, without
`--release`. They are spoken only.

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
was asked to go on are in `marks` of the report, and `continuation` holds the words of that
request as the server handed them to the adapter. Gemini Live can still hold them back.

```sh
bun run build
bun tests/live/tool-choice-probe.ts --runs 0 --offer-runs 0 --interrupt-runs 2 --reconnect-runs 2 \
  --max-usd 1 --report disturbed.json
```

This makes one run of each flow per provider and language, 8 runs. See the
[release check](release-live-check.md) for what a release needs. A real loss of the network can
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

`--cases` takes case IDs or kinds, separated by commas. A scored run sets aside 0.08 USD, an interrupted
or lost connection run 0.10 USD and an offer run 0.15 USD, each call ending at that amount. A run counts its upper bound, and that reservation only when an open amount has no
limit, see [cost](release-live-check.md#cost). Expected real cost of these two commands is about
1.50 USD together, an estimate from list prices and not a measurement.

The limit holds before each run. Inside a run, a turn ends after 40 seconds or eight tool calls. No
provider offers a hard spending cap, so a run that costs more than it set aside can pass the limit
by that difference.

`--quiet 20` waits 20 seconds of silence instead of 6 before a turn ends, to tell a late handoff
from a missing one. A turn may then take that much longer and costs more. Such a run is for
diagnosis only.

Per run the report says when the first words came (`spokeMs`) and when the first handoff began
(`handoffMs`), both from the end of the request. The `handoff` column shows the time between the
two. A call that did not succeed carries its shortened reason (`error`) when the tool journal has
one. Internal errors of OVH have none there.

The report holds, per run, the calls, their outcomes, what reached the MCP servers, the answer, the
time, the cost and every tool name that was offered.

Every paid run is also booked into the spend of this computer, which stops it at 20 USD a month, and
at 5 USD for the version that `--target` names, see [cost](release-live-check.md#cost). These runs
never count for a release. `--release` makes those, and takes only `--provider`, `--target`,
`--report`, `--max-usd` and `--recordings`, see [before a version](release-live-check.md#before-a-version).

## Without a provider

`--replacement faithful` plays a fixed model over the wire format of each provider and sends
nothing out. `agent`, `placeholder` and `invented` play mistakes seen in real calls, which the
probe must fail. `late` and `stale` play the two ways the offer change can go wrong. `announce`
lets GPT-Live announce its handoff before the reasoning model starts, which must not end the turn.
The replacement takes no audio. The probe tells it what was said, so no recording is needed. As in
the paid runs, its GPT-Live never acts on context appended for the voice model. A typed request
reaches its fixed model only as a backend message with a run.

## What we know

Findings that still hold, with models `gemini-live-1` and `gpt-live-1.1` (reasoning model
`gpt-6-luna`), over WebRTC and spoken unless an entry says otherwise, such as GPT-Live 1.2. The counts are small: they show
what a model did, not what it always does. Replace an entry when a newer measurement says otherwise. Earlier
measurements are in the Git history of this file.

### Tool choice

| Finding                                                                          | Evidence                                                                                                                                                                                                                        |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tools of connected servers must be in the offer from the start.                  | Asking a session with Gemini Live: 0 of 8 before, over WebSocket and in part typed, 2 of 2 after (DR-2006).                                                                                                                     |
| The search must name servers whose tools are not declared.                       | Large catalog with GPT-Live: 0 of 4 without that note, 6 of 6 with it (DR-2006).                                                                                                                                                |
| One search over all servers saves steps.                                         | GPT-Live: 2 steps instead of 4, about 37,000 instead of 62,000 tokens of the reasoning model (DR-2013).                                                                                                                         |
| GPT-Live calls a found tool through `mcp_call`, Gemini Live by its name.         | GPT-Live 6 of 6 catalog runs. Gemini Live 3 of 3 in English. In German it needed 4 to 5 steps and a corrected field in 3 of 3 (DR-2013).                                                                                        |
| Unused required fields get invented values.                                      | Own tool with Gemini Live over WebSocket, typed: first call right in 1 of 4, then 8 of 8 when fields could be left out (DR-2012).                                                                                               |
| GPT-Live needs a rule to hand a request over, or it sometimes only announces it. | English own tool: 4 of 6 before, 16 of 16 after. The earlier state did not offer connected tools directly. Another one that did missed 3 of 16 English handoffs, so the gain is smaller than the first pair suggests (DR-2022). |
| Typed text in a GPT-Live call must also go to the reasoning model.               | 0 of 7 before, 6 of 6 after (DR-2020).                                                                                                                                                                                          |
| A tool can join during a call.                                                   | Both providers called the new tool in the same turn in 2 of 2 runs (DR-2013).                                                                                                                                                   |
| A search that weighs the thing over a general verb keeps the large catalog.      | Catalog cases 8 of 8 with each provider on `e2ad85b4` (DR-2053).                                                                                                                                                                |

### Time of day

"What time is it?" from a browser in Asia/Tokyo, German and English, 2026-12-26 (DR-2044). A rough
time such as "just past six" counts within ten minutes.

| Finding                                                                         | Evidence                                                                                                                                                            |
| ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A UTC time in a later input beats the local time in Gemini Live's instructions. | The state brief with its UTC time followed the instructions: 0 of 8 spoken on `9c70ffe6`. With the local time repeated as the last input: 8 of 8 on `dc20fe54`.     |
| GPT-Live takes the local time from its instructions.                            | 8 of 8 spoken on `9c70ffe6`.                                                                                                                                        |
| A simple typed question gets no tool call in a call.                            | GPT-Live 1.2, rule for typed words added: 16 of 16 on 2026-12-31, before 14 of 18. Typed requests for a tool 12 of 12 (DR-2081).                                    |
| A typed message with its local time beside the words gets that time.            | 4 of 4 typed with each provider on `9c70ffe6`.                                                                                                                      |
| Calling all times in data UTC shifts a time that has no zone.                   | A tool said 07:40, the caller was at UTC+1: 8:40 in 5 of 24 catalog answers on `5dcfd859`, 4 of them Gemini Live (DR-2073).                                         |
| Converting only a time that names its zone leaves a time without one as it is.  | 07:40 said as 7:40 in 6 of 6 catalog runs that named it, out of 10, on `7c169fb2`, 2026-12-27. A catalog run counts for this only when it names the time (DR-2073). |
| A time that ends in `Z` is still converted.                                     | `clock-utc` on `7c169fb2`: Gemini Live 6 of 6, GPT-Live 1.2 3 of 4, which once said 4:40 for 13:40 (DR-2073).                                                       |
| The time now stays right with Gemini Live's changed last input.                 | Right time on `7c169fb2`: Gemini Live 6 of 6, GPT-Live 1.2 4 of 4, one of them after a tool call that was not wanted (DR-2073).                                     |

### Skills

80 invented skills, spoken requests with a fitting skill, German and English (DR-2028):

| Overview                           | GPT-Live, right skill | Gemini Live, right skill | Input of the first step, GPT-Live and Gemini Live |
| ---------------------------------- | --------------------- | ------------------------ | ------------------------------------------------- |
| full descriptions                  | 8 of 8                | 8 of 14                  | 26,500 and 19,100 tokens                          |
| first sentence only                | 7 of 12               | 14 of 16                 | 15,200 and 12,200 tokens                          |
| first sentence and when it applies | 14 of 14              | 11 of 12                 | 16,700 and 12,950 tokens                          |

- Gemini Live looks for skills with `mcp_discover`, so that search names them too.
- Without the sentence that says when a skill applies, the voice model of GPT-Live answered itself.

### Speech and connection

| Finding                                                                                                                   | Evidence                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Both providers send the start of the first answer, and Chromium plays it.                                                 | 12 of 12 on `89ad69e7`, first sound after 0.8 to 1.2 s. Again 8 of 8 on `38087451`, 2026-12-26, four per provider, after 1.0 to 1.2 s (DR-2032).                                                                                                                                                                                  |
| An iPhone needs a playing element before the first packet.                                                                | See [start of playback](iphone-call-test.md#start-of-playback).                                                                                                                                                                                                                                                                   |
| The transcript runs ahead of the sound.                                                                                   | After a loss, 0 of 4 answers went on at the right place (DR-2033).                                                                                                                                                                                                                                                                |
| The model must be told the sentence to start again with.                                                                  | GPT-Live 4 of 4, Gemini Live 7 of 7. A number of missing sentences was ignored by GPT-Live (DR-2040).                                                                                                                                                                                                                             |
| GPT-Live 1.2 can skip past the sentence it was told to start with, to where the restored history ends.                    | 3 of 6 German and 0 of 6 English runs on `5dcfd859`, 2026-12-27, one of them then started again at March. With the cut put back and a clearer notice on `a1fa4144` and `805c8dea`: 0 of 6 German, 2 of 6 English. Both times it said May, then started again at March and went on to the end, so nothing stayed unsaid (DR-2072). |
| The text of GPT-Live 1.2 runs at least 0.7 to 1.8 s ahead of the sound.                                                   | 8 recordings of the lost connection on `5dcfd859`, pauses between sentences against the text at the loss (DR-2072).                                                                                                                                                                                                               |
| After an interruption the old answer stops within 2 s.                                                                    | 1.4 and 1.6 s with GPT-Live, 0.5 and 1.3 s with Gemini Live (DR-2033).                                                                                                                                                                                                                                                            |
| A notice goes out one second after a noise that Google did not take for speech, and Gemini Live talks during a slow tool. | 2 of 2 each on `09546c48`, 2026-12-26, with a synthetic hum and a tool of 12 s (DR-1988, #372).                                                                                                                                                                                                                                   |

### Microphone turned on again

The model turns the microphone off, the caller presses **Unmute microphone** and asks whether the
model still hears them, spoken, German and English, 2026-12-26 (DR-2052). Only runs in which the
microphone was off count for the first two rows.

| Finding                                                                   | Evidence                                                                                                                                                                               |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Gemini Live believes its own `microphone_off` until it is told the state. | Said that it hears: 0 of 4 with nothing told, 3 of 8 with words in the tool result (`b441acd9`), 8 of 8 with a silent note on the press (`fdb8671d`).                                  |
| GPT-Live answered correctly in all three states.                          | 3 of 3, 4 of 4 and 4 of 4.                                                                                                                                                             |
| GPT-Live does not always hand the request to turn the microphone off.     | 4 of 8 on `fdb8671d`: no handoff and no call, three times after announcing it ("Sure, muting your microphone now.") and once after saying that it cannot. Also seen before the change. |

### Typed answers

`typed-text-probe.ts` with the text models `gemini-helium` and `gpt-6-luna`, four runs per case in
German and English, 2026-12-27: `3b690f82` against `e00758b2` with the same test files (DR-2054).
A recap asks for a summary of a conversation with a delegated job, a text and a notice.

| Finding                                                           | Evidence                                                                                                                                                            |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Asking for the user's words keeps internal wording out of Gemini. | Recap with Gemini: 0 of 8 before, 8 of 8 after. All 8 earlier replies named a revision, 6 of them also an internal ID.                                              |
| GPT recaps were plain before the change.                          | 8 of 8 before and after.                                                                                                                                            |
| A typed cancellation still sends the user to the app.             | Gemini 8 of 8, GPT 8 of 8. The probe scored GPT 6 of 8: its rule did not read “hasn’t been cancelled yet”. Both replies pass the corrected rule. Old state not run. |

### Limits of the probe

- The transcription mishears single spoken numbers. The closing answer after a lost connection is
  judged by the model's own transcript.
- The synthetic voice gets `SH-4821` or "codex-review" wrong at times. Read `heard` first.
- One GPT-Live run without a fitting skill got no answer in time. It did not happen again in four
  repeats.

## Microphone turned on again

A model that turned the microphone off is told silently when the caller turns it on again. This
case asks whether it still says that it cannot hear although it does: the caller has the microphone turned off by voice, presses
**Unmute microphone** in the web app and asks whether the model still hears them, in German and
English in turn. A run passes when the answer says that the model hears and no call control
follows. A run is not checked when the model did not turn the microphone off, the turn did not
finish, an error occurred, the provider did not understand the question or the answer says neither.
Read such an answer yourself. The report also says whether the provider took the note (`told`) and,
under `request`, what was heard, said and called while turning the microphone off.

```sh
bun run test:microphone-live --max-usd 1 --runs 8 --report microphone.json
```

The run needs `OPENAI_API_KEY` and `GEMINI_API_KEY`, or one of them with `--provider`. macOS makes
the spoken requests with `say`; elsewhere `--recordings <folder>` holds them. `--replacement` runs
the case against the local stand-ins, which says nothing about the providers. It is not part of a
release.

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
nothing about Google. Both cases passed twice with Gemini Live on 2026-12-26 (DR-1988).
