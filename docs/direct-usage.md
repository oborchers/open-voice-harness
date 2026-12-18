# Direct API usage

## Calendar warnings

Open **Settings → Cost warnings** to see today's and this month's direct API
costs. Like `ovh usage`, the report reads one runtime database. When profiles
use different databases, the report uses the active database. Choose a named
time zone and enter a positive USD
threshold for either period. Leave an amount blank to turn that warning off.
Both warnings start off, and the time zone starts at UTC. The preferences are
shared across this installation, including profiles that use different databases.

The browser shows a warning when reported amounts plus estimates reach the
selected threshold. The comparison uses the journal amounts before rounding for
display. Calls, requests and background work continue after a warning. A warning
takes no model call. Existing per-call limits apply as configured.

The report distinguishes provider-reported amounts, estimates, pending evidence
and usage without a price. It also shows when recording began and whether the
period started earlier. A missing amount contributes no known cost. Agents
using their own login can incur charges with a separate payer. Compare the
journal with provider invoices for actual billed totals.

The operator API reads `GET /v1/settings/cost-warnings`. Add
`?includeDisabled=true` to include reports for periods with no threshold.
`PUT /v1/settings/cost-warnings` replaces the preferences with a `timeZone`
and optional `dailyUsd` and `monthlyUsd` fields. Omitting either amount turns
that warning off. Period start and end are returned as UTC timestamps. A
`preferencesAvailable` value of `false` means the saved preferences could
not be read and the warnings need attention.

## Journal and CLI

Run `ovh usage` on the server host to read usage across conversations in one
runtime database. Run it from the server’s working folder with the same
`--home` and, if applicable, `--profile`. After a settings import, the report
reads the database selected by the imported settings. Both timestamps need a time zone. The range includes its start and
excludes its end. For a local calendar day or month, supply the time zone offset
at each boundary.

```sh
ovh usage --from 2027-01-01T00:00:00+01:00 --until 2027-02-01T00:00:00+01:00
```

The JSON report has totals by source, payer, provider and model, and a page of
individual evidence. Use `--offset` with `nextOffset` to read more evidence.
`knownUsd` adds the amounts attributed to the operator's APIs. `reportedUsd`
and `estimatedUsd` distinguish provider amounts from estimates under each total.
Read `complete` and each group's `missing` alongside the amount. An amount of
zero with missing evidence is only the sum of the available receipts.

| Source         | Evidence                                                                                                                                                                                                                                                                         |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Voice          | GPT-Live reports cumulative seconds by provider connection. An explicitly configured rate or the documented default model rate supplies an estimate. Gemini Live reports token usage and an estimate for the supported priced model. Other models can still report tokens.       |
| Reasoning      | GPT-Live's hosted Responses supply input and output tokens separately from voice time. Client delegation records its model HTTP attempts and any returned usage.                                                                                                                 |
| Text           | The separate text endpoint records each HTTP attempt. Text sent directly through Live references the owning connection in `includedIn`. Its pool of voice and hosted reasoning usage has no separately attributable amount for that input.                                       |
| Summaries      | Responses supplies token counts. The configured summary tariff estimates the amount even if OVH cannot use the returned summary.                                                                                                                                                 |
| Titles         | The opted-in connection records the HTTP attempt and uses its configured token rates to estimate the title cost, including a late reply after history deletion.                                                                                                                  |
| Built-in agent | Each separate model request, including compaction, can record consumption. Existing configured token rates or already-fetched exact-model catalog rates supply estimates. A documented charge in an OpenRouter chat reply takes precedence.                                      |
| Agent          | The acceptance records the execution route and any recorded working folder. The built-in task receipt carries its task ID. Its top-level acceptance carries no amount because the inference receipts account for those calls. An agent using its own login has a separate payer. |
| Tools          | Hosted tool items, credentialed declarative HTTP calls and keyed built-in search calls are tracked. Exa can return an estimated amount. Tavily can return credits, which remain separate from USD. Generic tools and Brave Search can leave a pricing gap.                       |

Model and keyed tool attempts use the time OVH sends the request. A hosted
response uses the provider creation time when available. Voice samples use the
time OVH observes them. A cumulative increase spans the interval between
observations. If the interval overlaps two queried periods, the report shows a
gap for that increase because it cannot assign the usage precisely. A new
identified reading with the same cumulative total can narrow the next interval.
The final provider reading can arrive after the call or after a new connection
has opened. The old connection keeps that receipt and bounds it by its recorded
close time. Until a final statement arrives,
an open connection leaves overlapping periods incomplete. After close or restart,
its missing final statement applies only to the period it could affect.

A network failure after dispatch can leave a gap even if the request produced
no usable result. Gemini has no per-usage identifier or final cumulative
statement. OVH keeps observations from the live transport and cannot reconcile
provider replays or unreported usage from those packets. The voice price
estimates do not reconcile standby discounts or credits against the provider
invoice. Unauthenticated compatible model endpoints have an unknown payer.
Remote MCP execution supplies no general-purpose billing contract.

The search tool reads documented evidence from [Exa Search](https://exa.ai/docs/reference/search)
and [Tavily Search](https://docs.tavily.com/documentation/api-reference/endpoint/search).
[OpenRouter chat usage](https://openrouter.ai/docs/cookbook/administration/usage-accounting)
supplies USD-denominated credits in the existing model response. The journal
does not call separate provider reconciliation endpoints.

`coverageSince` marks when this installation first began collecting usage.
Earlier periods are incomplete. Existing diagnostic events remain available in
`ovh report` for their individual conversations. The usage journal survives
restarts and conversation and diagnostic history cleanup. It is local to the
runtime database. The report performs no currency conversion or budget
enforcement.

## OpenAI model estimates

For direct OpenAI text requests and GPT-Live hosted Responses, OVH estimates
standard token charges for the following models and their dated snapshot IDs.
All rates were checked on 2026-12-18. Values are USD per million tokens.

| Model         | Input | Cached input | 30-minute cache write | Output | Official source                                                      |
| ------------- | ----- | ------------ | --------------------- | ------ | -------------------------------------------------------------------- |
| gpt-6-luna    | 0.10  | 0.01         | 0.125                 | 0.50   | [Pricing](https://developers.openai.com/api/docs/pricing)            |
| gpt-6.1-terra | 1     | 0.05         | 1.25                  | 5      | [Pricing](https://developers.openai.com/api/docs/pricing)            |
| gpt-6.2-sol   | 2     | 0.10         | 2.50                  | 10     | [Pricing](https://developers.openai.com/api/docs/pricing)            |
| gpt-6.3-astra | 8     | 0.40         | 10                    | 40     | [Pricing](https://developers.openai.com/api/docs/pricing)            |
| gpt-6-astra   | 10    | 1            | 12.50                 | 50     | [Model](https://developers.openai.com/api/docs/models/gpt-6-astra)   |
| gpt-6.2-astra | 8     | 0.40         | 10                    | 40     | [Model](https://developers.openai.com/api/docs/models/gpt-6.2-astra) |
| gpt-6.1-sol   | 2     | 0.10         | 2.50                  | 10     | [Model](https://developers.openai.com/api/docs/models/gpt-6.1-sol)   |
| gpt-6-sol     | 2     | 0.20         | 2.50                  | 10     | [Model](https://developers.openai.com/api/docs/models/gpt-6-sol)     |

Requests above 272,000 input tokens multiply input and cache rates by two and
output rates by 1.5. Output includes reasoning tokens. Explicit text rates take
precedence. Other endpoints and models retain their configured or catalog rates.
Models without a known rate keep their price unavailable. These standard
estimates do not reconcile processing-mode or regional premiums, or extended
cache-retention charges, with the provider invoice.

An open voice connection reports `connection_usage_pending` until the provider
supplies its final statement. This keeps the estimate incomplete without
claiming the statement is missing before the call ends. After close or restart,
`final_connection_usage_unconfirmed` identifies a genuinely unconfirmed ending.
A late final statement clears that gap on its original connection.
