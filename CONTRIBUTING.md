# Contributing to Open Voice Harness

Issues and pull requests are the public collaboration channels for this project.
Read the [Code of Conduct](CODE_OF_CONDUCT.md) before participating. Report
vulnerabilities privately through [SECURITY.md](SECURITY.md).

## Set up development

Use Git and Bun **1.4.5**. The delivery gate also requires Python 3.9 or later, `gitleaks`, `oasdiff` and
`openssl` on PATH. Clone the repository and verify the baseline:

```sh
git clone https://github.com/oborchers/open-voice-harness.git
cd open-voice-harness
bun install --frozen-lockfile
bun run build
bun run check
```

The install's `prepare` script sets `core.hooksPath` to `.githooks`. Preserve
any existing hook policy before installing. The pre-push hook runs the full
`bun run check` gate. Never bypass it. There is no active GitHub Actions
workflow for this increment, so report local gate results in the pull request.

## Choose a focused change

Open an issue before changing product scope, architecture, public contracts,
release policy, or major dependencies. Describe the problem, intended result,
and limits before substantial work begins. Keep unrelated cleanup separate.

Read [AGENTS.md](AGENTS.md), the [architecture](docs/architecture.md),
[runtime contracts](docs/runtime-contract.md), and
[test strategy](docs/test-strategy.md) for the engineering rules.

- Author wire payloads in `schemas/runtime.json`, then run `bun run generate`.
  Review the generated diff. Do not edit generated artifacts directly.
- Keep `@ovh/core/contracts` dependency-free. Use package exports for imports
  across packages. Bootstrap is the composition root.
- Place operating-system integration in `packages/server/src/platform`.
- Preserve the typed boundaries for external content, profiles, and task text.
- Keep production packages free of owner-specific names, paths, and hosts.

A voice provider implements `LiveAdapterDefinition` and declares its model,
transport, settings, and capabilities in its descriptor. Use the fake Live
adapter and its [conformance probes](tests/conformance/live/fake.ts) as a
starting point. Test each declared capability against the provider wire.

## Add or change an adapter

Update the [Live capability matrix](docs/live-capabilities.md) for each affected
endpoint, model and transport. Cite official limits, explain concrete security
boundaries and document how to turn optional limits and saving modes off. Leave
provider defaults in effect when the user has supplied no value.

Preserve complete content across packet boundaries and preserve the session and
in-flight work across reconnects where supported. Add conformance cases that
inspect the requests or events actually sent. Cover lossless splitting,
resumption and disabled limits when those capabilities apply. Give unsupported
combinations a specific model or protocol reason.

## Verify changes

Add focused regression tests for behavior changes. Tests must use free protocol
fixtures and fake providers. Do not introduce paid probes into automated tests
or the delivery gate. No paid service or production credential is required for
`bun run check`.

```sh
bun run test
bun run test:integration
bun run check
```

Unit tests block network APIs and subprocess escapes. Integration tests exercise
loopback listeners and executable smoke tests. The full gate also checks strict
TypeScript, formatting, dependency directions, generated artifacts, guardrail
fixtures, coverage, dependency licenses, advisories, and standalone distribution.
Report any skipped platform verification explicitly.

Before **every release**, the owner must complete the
[release listening checklist](docs/release-listening-checklist.md) on the
candidate build and the [platform smoke checks](docs/distribution.md). Record
the candidate commit and results. A failed listening item blocks release.
Automated tests and logs do not prove what was heard. Live probes are separate,
manual checks and can incur provider costs.

## Submit a pull request

Merge current `main` into your branch when updating it. Do not rebase a shared
branch or force-push. Run the full gate before delivery and inspect the complete
diff. The pre-push hook also runs the gate on each normal push.

Explain the problem, resulting behavior, and exact verification. Link the
relevant GitHub issue when one exists. Update documentation when contracts
change. Include no credentials, private transcripts, runtime state, generated
build output, or machine-specific paths.

## License terms

Open Voice Harness uses the [MIT License](LICENSE). Contributions are accepted
under those same terms. No contributor license agreement or Developer
Certificate of Origin sign-off is required.
