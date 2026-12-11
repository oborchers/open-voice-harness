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
The offline model retains recent text, extracts labelled important facts and merges its previous memory. This
proves incremental plumbing and preservation, not a real model's extraction
quality. All 60 requests include only the previous summary and the new batch.
The fixture explicitly allows USD 0.10 per hour to admit its longer fake prose.
The production default remains USD 0.05. Its maximum material size is 8,440 characters.

The fake estimates input tokens as `ceil(fullResponsesRequest.length / 4)`,
including instructions, schema, envelope and new entries. Output tokens use
`ceil(JSON.stringify(summary).length / 4)`. These are character-based token
estimates, not provider tokenizer counts or an invoice. Production uses returned
`input_tokens` and `output_tokens`. Token counts are logged by `summary.updated`.

| Synthetic hour observation | Value |
|---|---:|
| Requests | 60 |
| Estimated input tokens | 146,853 |
| Estimated output tokens | 89,392 |
| Input USD at 0.10 per million | 0.0146853 |
| Output USD at 0.50 per million | 0.0446960 |
| Estimated summary USD per conversation hour | 0.0593813 |

Arithmetic: `(146853 * 0.10 + 89392 * 0.50) / 1000000 = 0.0593813 USD`.
The test prints all counts and the arithmetic from the same run. This excludes
Live audio, the Live Responses backend, tools, regional premiums, and any paid
provider activity. No paid call was made for this measurement.

Rates are Standard short-context text rates for `gpt-6-luna`: USD 0.10 input and
USD 0.50 output per million tokens. Source: [OpenAI model documentation](https://developers.openai.com/api/docs/models/gpt-6-luna),
retrieved 2026-12-11. No cache discount is assumed. The production request limits
output to `3 * summary.maxCharacters + 512` tokens (18,512 by default) and sets reasoning effort to `none` for this model.
Configured rates must cover any different model or pricing tier. The fake keeps
verbatim discussion instead of performing model-quality prose compression, so
its larger output estimate is not a forecast of real summarizer costs.

The tests also prove role-preserving renewal and long-gap recovery, one summary
on idle wake, no standby injection, one silent bridge per provider generation under repeated context
pressure, bounded encoded injection frames, durable budgets across SQLite reopen,
coalescing of streamed deltas, failure without stopping PCM, and abort on finish.
The injected early facts remain available even after ordinary restoration history
has dropped them. This is inspection of the supplied context, not a claim that a
live model answered a comprehension question correctly.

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
