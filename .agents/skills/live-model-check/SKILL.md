---
name: live-model-check
description: Measure how Open Voice Harness behaves with real voice and text models, and judge the result. Use before merging a change to tools, their descriptions, the tool offer, model instructions, a live adapter, the call's media connection, typed replies, titles or summaries, for the full check before a release, and when a live model picks a wrong tool, goes silent, repeats or skips something. Covers which probe fits, how many runs, cost, how to tell a product fault from a probe fault, and where results go. Not for unit, integration or browser tests without a provider.
---

# Live model check

The probes exist. This skill says which one to use and how to believe its answer. Read
[the probe](../../../docs/tool-choice-probe.md) for options and
[the release check](../../../docs/release-live-check.md) for flows and thresholds.

## Before you spend money

- For a release, do every free check and the fresh installation first. The paid check is the last
  step before the tag, see "Before a version" in the release check.
- Paid runs need the owner's approval, which can be standing. The limits are 5 USD per version and
  20 USD per month, held by the [spend record](../../../docs/release-live-check.md#cost) that every
  paid probe books into. Never switch a limit off without the owner. Pass `--max-usd` to every run
  but `--release`. If approval or keys are missing, prepare the command and stop.
- Keys go only into the environment of the probe. Never print, log or store them.
- Rehearse for free where the probe can. Cases and offer runs take `--replacement faithful`, the
  waiting cases take a plain `--replacement`. The first answer, interruption, lost connection and
  `--release` have no rehearsal.
- The probes for typed messages and for titles and summaries send nothing without `--execute`. Their
  dry run ends well and has measured nothing: look for `"executed":true` or the results.
- Check the commit and the working tree of the checkout you measure, then build. Write the commit
  down. A patch that did not apply measures the old product.

## Choose the probe

| Change or symptom                                    | Probe                                                    |
| ---------------------------------------------------- | -------------------------------------------------------- |
| Tools, descriptions, offer, instructions, delegation | `tool-choice-probe.ts`, cases `session,own,catalog,none` |
| Skills, their overview or search                     | the same with `--cases skill`                            |
| Tools that join or leave during a call               | `--offer-runs`                                           |
| Missing first words, playback, mute, microphone gate | `--first-answer-runs`                                    |
| Interruption, lost connection, continuing an answer  | `--interrupt-runs`, `--reconnect-runs`                   |
| Notices after a noise, a slow tool with Gemini Live  | `bun run test:wait-live`                                 |
| The model on the microphone after the caller's press | `bun run test:microphone-live`                           |
| Typed messages outside a call                        | `bun run test:typed-text-live`                           |
| Titles and summaries                                 | `bun run test:titles-summaries-live`                     |
| Release                                              | the steps under "Before a version" in the release check  |

Measure **both providers**. A sentence that helps one can hurt the other.

## Measure

1. **Old state first.** Run the case on the commit before the change. Without that number you cannot
   say that anything got better.
2. **One change at a time.** Change the text or the code, not both, and keep the request the same.
3. **Enough runs.** One run finds a broken setup. Two per case and language show a clear fault. Use
   four to eight before you claim an improvement or decide between two wordings, and say the
   count: "7 of 8", never "works".
4. **German and English, spoken.** Add typed runs when typed input takes another path.
5. **In parallel, one report each.** At most two processes at a time. Start long runs in the
   background and put no `timeout` around them. It ends the probe without a report.
6. **Control cases.** After a change to instructions or tools, also run the kinds that you did not
   mean to change.

## Judge a failure

Open the report and the recording before you change anything. A failed run has one of three causes:

| Cause       | Signs                                                                                                                           |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Your setup  | `NOT CHECKED`, page closed, "payment required", no ready provider, wrong commit, all runs of one provider fail at once          |
| The probe   | `heard` differs from what was asked, a number spelled differently, an answer that is right but scored wrong, an unclear request |
| The product | the right request was heard, the offer held the tool, and the model still did something else, in more than one run              |

- Fix the setup and repeat. Such a run counts neither for nor against the product.
- When the probe is wrong, correct its rule, add a test for it, and score old and new runs by the
  same rule.
- When the product is wrong, name the cause from the report first: what was heard, what was offered,
  what was called, what the page played. Then fix the cause. Do not add a sentence to the
  instructions because a run failed once.
- A single miss that is neither setup nor probe is a miss of the model. Count it, name it and go on
  while the flow stays above its bar.
- Read the answers of passed runs too. The probe checks only what it knows, and a wrong time or a
  false claim once passed that way.
- Never relax a threshold to make a check pass.

## What helped before

- Models use a tool that is in the offer and rarely search for one that is not. Make one search find
  everything, and let it say what else exists.
- A field needs a description that says when to leave it out. Required fields that a call does not
  need get invented values.
- Say when something applies, not only what it is.
- Name the exact place or value. "Start again with the sentence that starts with …" worked. "Three
  sentences back" was ignored.
- Text runs ahead of sound. What the transcript shows was not always heard.
- A shorter context did not make tool choice worse where the deciding sentence stayed.

## Record

- Put current findings into "What we know" in the probe document: date, commit, models, runs, result
  and what follows from it. Replace a finding that no longer holds. Git keeps the old one.
- Put the numbers into the pull request, also when there was no gain, and name what was not measured.
- Release results come from `--release` alone, which measures what is missing, from a clean
  checkout only, and writes `tests/live/results/`. A check without a miss is 88 runs and counts
  about 1.90 USD. Never edit a result: a miss stays until the code changes. Only an exception that the
  owner approved is written by hand, with the one version that it is for.
- A passed check says that no plain fault showed, not that a case hits reliably, see
  [what the check does not show](../../../docs/release-live-check.md#what-the-check-does-not-show).
- No keys, private names or real conversations in reports, fixtures or documents.
- Say what a headless browser cannot show: a phone, a loudspeaker, a real loss of the radio.
