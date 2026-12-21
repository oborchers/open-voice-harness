# Contributing to Open Voice Harness

Issues and pull requests are the public collaboration channels for this project.
Read the [Code of Conduct](CODE_OF_CONDUCT.md) before participating. Report
vulnerabilities privately through [SECURITY.md](SECURITY.md).

## Set up development

Use Git and Bun **1.4.5**. Fork [the repository](https://github.com/oborchers/open-voice-harness)
on GitHub, then clone your fork. Replace `YOUR-GITHUB-USERNAME` with your GitHub
username.

```sh
git clone https://github.com/YOUR-GITHUB-USERNAME/open-voice-harness.git
cd open-voice-harness
git remote add upstream https://github.com/oborchers/open-voice-harness.git
git fetch upstream main
git switch -c my-change upstream/main
bun install --frozen-lockfile
```

### Optional pre-push hook

Installation leaves Git hooks alone. To run `bun run check` automatically
before pushing, inspect your current setting, then opt in if you have no
existing hook policy to preserve.

```sh
git config --show-origin --get-all core.hooksPath
git config --local core.hooksPath .githooks
```

The first command prints nothing when the setting is unset. Also check for
hooks in the default Git hooks directory before changing the path. Keep any
existing hook setup and never bypass an active hook.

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

## Add a database migration

Put each runtime schema change in the next numbered TypeScript module in
`packages/core/src/migrations` and import it into the register in `index.ts`.
Use the same number in the filename and the exported `version`. Keep published
migrations fixed. Write self-contained SQL so later query edits cannot alter
earlier migrations.

The runner starts an empty database at version 0 and commits each migration
with its SQLite `user_version`. Leave transaction control and version updates
to the runner. Check that the migration preserves existing rows and handles
all schema variants at the previous version.

Keep the SQL fixtures in `tests/fixtures/runtime-schema-*.sql` frozen. The
platform test upgrades them and compares their table, index, and trigger
definitions with those of a fresh database. Use the platform and SQLite schema
tests for focused verification. The distribution test also runs a migration
using the compiled executable.

## Verify changes

Add focused regression tests for behavior changes. Tests must use free protocol
fixtures and fake providers. Do not introduce paid probes into automated tests
or the delivery gate. No paid service or production credential is required for
`bun run check`.

### Fast local verification

```sh
bun run check:fast
```

This runs formatting, strict types, lint, dependency directions and every unit
test without coverage instrumentation. It also runs affected integration and
browser tests. Selection follows imports and executable path references from
tracked changes and untracked files against the same baseline as the full gate.
Changes to the built web client select all browser tests. Schema, dependency and
build changes select all integration and browser tests. Broad changes can exceed
the two-minute target. No tests are truncated to meet a time limit.

Add test paths for runtime dependencies that are not expressed through imports
or source paths. Explicit paths extend automatic selection:

```sh
bun run check:fast -- tests/integration/platform.test.ts
```

The fast check builds assets before affected tests and the native archive before
distribution tests. The full Linux CI remains required for every pull request.

The file growth guard runs in both checks. It counts lines like ESLint with
`skipBlankLines` and `skipComments`, including imports and types. Each production
file may have at most 400 lines, as ESLint `max-lines` also enforces. A file above 400 in the baseline may not grow. New paths, including renames,
have no baseline allowance. ESLint suppression comments do not disable this guard.
The guard reads the working tree, including untracked files. On topic branches,
it uses the merge base with upstream/main (origin/main when upstream is absent).
On local main, it uses the first parent of HEAD so committed growth is checked too.
Pull requests use their target merge base; main push CI uses the previous main tip.
Missing commits and Git read failures stop the check.

### Focused tests

Pass a file to Bun to run one test suite. Keep the network-blocking preload
when running a unit test. Build the web client before integration tests that
start the server and serve the client.

```sh
bun test --preload ./tests/unit/preload.ts tests/unit/owner-replay.test.ts
bun run build
bun test tests/integration/platform.test.ts
```

Unit tests block network APIs and subprocess escapes. Integration tests exercise
loopback listeners and executable smoke tests. To run the distribution tests
separately, build the native standalone archive first.

```sh
bun run build:distribution --target=native
bun run test:distribution
```

### Full verification in Linux CI

Install Python 3.9 or later (`python3`), `gitleaks`, `oasdiff`, and `openssl`
on PATH to reproduce the full gate locally when diagnosing a CI failure.
Routine local work uses `bun run check:fast`.

```sh
bun run check
```

The gate builds the native archive and runs every test. CI runs its static,
build, browser, unit, integration and coverage parts as separate jobs. Four
integration shards cover every discovered integration test once. Their Istanbul
reports merge with unit coverage before the unchanged per-module thresholds and
module completeness checks. Browser tests run together in one Bun invocation.
The required `check (ubuntu-latest)` job succeeds only when every part succeeds.
The optional pre-push hook still runs the full gate if enabled. Existing hooks
are never changed by installation.

The gate also checks strict
TypeScript, formatting, dependency directions, generated artifacts, guardrail
fixtures, coverage, dependency licenses, and advisories. Full release verification
includes the [platform smoke checks](docs/distribution.md). Report any skipped
platform verification explicitly.

### Manual Linux container test

Use Docker for the Linux container smoke test. On an arm64 host, run the
following commands. On an x64 host, use `--target=linux-x64` for the build.

```sh
bun run build:distribution --target=linux-arm64
docker build -f tests/distribution/Dockerfile -t ovh-distribution-smoke .
docker run --rm --network=none ovh-distribution-smoke
```

For each release, run the [platform smoke checks](docs/distribution.md).
Use the [listening guide](docs/release-listening-checklist.md) to identify
any audible risk that automated checks cannot resolve. Test only the affected
scenes on the candidate. Record the commit and the result or the reason for
skipping listening. Live probes can incur provider costs.

## Submit a pull request

Fetch and merge `upstream/main` into your branch when updating it. Inspect the
complete diff and run the fast check locally. The full Linux gate must pass
before merge. Push your branch to your fork with `git push -u origin my-change`. Open a pull request from your fork's
branch into `oborchers/open-voice-harness:main`.

The GitHub Actions check on Linux is required. The first workflow
run from a new contributor's fork may need a maintainer's approval.

Explain the problem, resulting behavior, and exact verification. Link the
relevant GitHub issue when one exists. Update documentation when contracts
change. Include no credentials, private transcripts, runtime state, generated
build output, or machine-specific paths.

## License terms

Open Voice Harness uses the [MIT License](LICENSE). Contributions are accepted
under those same terms. No contributor license agreement or Developer
Certificate of Origin sign-off is required.
