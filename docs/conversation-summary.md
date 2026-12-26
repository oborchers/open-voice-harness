# Conversation compaction measurement

The optional compaction worker retains conversation context independently of Live's
recent-history window. The acceptance test runs without network access or paid
inference:

```sh
bun test --preload ./tests/unit/preload.ts tests/unit/summary.test.ts
```

The synthetic hour contains 60 minutes. Each minute adds a user transcript with
60 repetitions of a discussion sentence and an assistant transcript. The first
minute also introduces a decision, an unresolved question, a name and a number.
The offline model preserves the discussion, extracts labelled important facts
and merges its previous memory. The test verifies that the early decisions
survive subsequent updates. It prints request counts and estimated usage for
the synthetic hour. The fake divides input and output character counts by
four to estimate tokens. Real usage comes from the provider's
`input_tokens` and `output_tokens` fields and is recorded in `summary.updated`.
The fake keeps verbatim discussion and its usage is unrelated to real summary
quality or billing.

Summaries run on the voice provider's text model: GPT-6 Luna with GPT-Live and
Gemini Helium with Gemini Live. GPT-6 Luna has a context window of 1,050,000
tokens and an output allowance of 128,000, with separate long-context rates.
Gemini Helium has 1,048,576 and 65,536. Measured usage is tracked with or
without an optional hourly budget.
[OpenAI model documentation](https://developers.openai.com/api/docs/models/gpt-6-luna),
[Google model documentation](https://aistudio.google.com/docs/models/gemini-helium),
read 2026-12-26.

The tests cover role-preserving renewal, long-gap recovery, idle wake, silence
during same-session standby recovery, one bridge per provider generation,
lossless append splitting, context overflow, durable opt-in budgets, and
aborting a request on finish. No paid model request ran in these tests.

## Paid probe

The probe makes four titles and four summaries per provider from invented German
and English conversations, 16 requests in total. It sends nothing without
`--execute`, never retries, reserves the worst-case price of each request before
sending it and prints the duration and cost of each.

```sh
bun run test:titles-summaries-live --max-usd 0.5            # plan only
bun run test:titles-summaries-live --max-usd 0.5 --execute  # paid run
```

It reads `OPENAI_API_KEY` and `GEMINI_API_KEY` from the environment.
`--provider openai` or `--provider gemini` limits the run, `--report <file>`
writes the results as JSON. A title passes with one to eight words, a summary
when it keeps the names and numbers of the conversation. Read the wording
yourself; no run has judged its quality yet.
