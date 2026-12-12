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

The default production model is GPT-6 Luna. Its context window has 1,050,000
tokens and its output allowance is 128,000 tokens. The model has separate
long-context rates. The adapter uses the provider's default reasoning effort
unless the profile supplies a value. It tracks measured usage with or without an
optional hourly budget.
[OpenAI model documentation](https://developers.openai.com/api/docs/models/gpt-6-luna), read 2026-12-12.

The tests cover role-preserving renewal, long-gap recovery, idle wake, silence
during same-session standby recovery, one bridge per provider generation,
lossless append splitting, context overflow, durable opt-in budgets, and
aborting a request on finish. No paid model request ran in these tests.

## Proposed paid probe, not run

After explicit approval, ovh-main can run one synthetic transcript batch through
the Responses adapter, with one request, `max_output_tokens=18512`, and a maximum
reservation of USD 0.01. Use the existing credential runner, never a new secret
file. Proposed command interface:

```sh
bun run test:summary-live --max-usd 0.01 --requests 1
```

The command exists but was exercised only with `--fake`. The paid invocation
above remains a proposal for ovh-main after approval. It sends exactly one
synthetic batch, rejects quotes above the explicit cap before HTTP, applies the
same durable rolling-hour reservation, times out after 15 seconds and never
retries. Known unsent failures refund the reservation. Unknown outcomes retain it. Its state defaults
to `.ovh/state/summary-probe.sqlite`; `--state <path>` isolates a probe.
`--api-key-env <name>` selects an existing credential environment variable.

Offline verification uses the identical command with `--fake` and prints
estimated tokens. A paid invocation prints returned token usage, calculated
cost, the summary and the preflight quote. Compare the early decision and open
point with the fixed transcript. A real one-hour run requires separate approval.
The synthetic estimate does not substitute for a real quality or invoice
measurement.
