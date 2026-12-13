# Engineering

Use Bun 1.4.5. Run `bun install --frozen-lockfile` and `bun run check`.
The check is the delivery gate and is also `.githooks/pre-push`.
`bun install` activates the hook through the root `prepare` lifecycle script.
A normal `git push` then runs the full check. Preserve any existing repository
hook policy before installing. Never skip an existing hook. GitHub Actions also
runs the full check on Linux and macOS for pull requests and pushes to main.

Keep the provider's full capability. Maintain a checked capability matrix by
endpoint, model and transport. Justify each restriction with an official limit,
a concrete security reason or a documented way to turn it off. Omit unset
provider fields so provider defaults apply. Optional cost, time, length and
saving modes need an off state.

Keep all content accessible across bounded packets or buffers through splitting,
pagination or retrievable references. Preserve the session and in-flight work
on reconnect as far as the provider allows. Distinguish network loss, provider
expiry, user cancellation and unknown tool outcomes. Exercise each declared
capability through the actual provider payload and report why unsupported
combinations are unavailable.

## Boundaries

- Wire payloads are authored only in `schemas/runtime.json`. Run `bun run generate`.
  Generated artifacts are checked byte for byte. Do not edit them directly.
- `@ovh/core/contracts` is dependency-free. Executable ports reference generated
  wire types. Runtime APIs belong in `packages/server/src/platform`.
- Imports across packages use their exports. Bootstrap is the composition root.
  See `.dependency-cruiser.cjs` for enforced directions.
- Live model inputs use `ExternalEnvelope` or `ProfileText`. Agent submit and steer
  use `TaskText`, never trusted profile instructions. Only the core envelope boundary
  constructs these brands. User-visible spoken templates come from profiles.
- OS-specific constructs belong in `packages/server/src/platform`. The AST lint rule
  uses a counted, capped allowlist with a zero-violation baseline. HTTP routes are allowed.
- Core packages contain no owner-specific names, home paths or service hosts.

## API deprecations

Mark deprecated operations, parameters and fields in `schemas/runtime.json`.
Announce the replacement and earliest removal date in the release notes.
Keep the deprecated API working through that date and publish the deprecation
before removing it. Follow the [runtime contract](docs/runtime-contract.md#api-deprecations)
for sunset annotations and exceptions.

## Tests

`bun run test` blocks network APIs and subprocess escapes. Real loopback listeners
and executable smoke tests are in `bun run test:integration`. No paid service is
needed. The check compiles the native standalone archive before integration tests.
Distribution smoke tests extract it outside the checkout and exercise all sidecar
assets, restart and signal exit without Bun on PATH. The Linux proof uses
`tests/distribution/Dockerfile` with runtime networking disabled.
Deliberately invalid data lives in `tests/fixtures`, never in production.
The check proves that each guardrail rejects its fixture.

Coverage uses Istanbul instrumentation on Bun because Bun's native LCOV report
has no branch counts. Every production module must appear in the report. Generated
validators and type-only contracts are excluded. The process-entry error/signal
glue is covered by the executable smoke test rather than instrumentation.

## Changes

Keep TypeScript strict. Production files warn above 400 executable lines and fail
above 600. Functions allow 80 executable lines, complexity 15, nesting 4 and five
parameters. Test logic is linted and type-checked without production size limits.

The local gate needs Python 3.9 or later (`python3`), `gitleaks`, `oasdiff` and
`openssl` on PATH. The OAuth browser test generates a local TLS certificate. Bun audit checks production advisories. License inventory and an
allowlist include transitive production packages. TypeScript 6 is pinned
because the installed linter and graph analyzer reject the TypeScript 7 compiler API.

Knip reads package export/bin entries automatically. The generated validator is an
extra entry because it loads the format runtime used by the standalone output.
Tailwind is loaded by a CSS import, which Knip does not follow.
The Bun plugin is disabled in child workspaces because otherwise it interprets
the root preload path relative to each child. The root plugin stays enabled.
Only the dependency graph and license inventory CLIs need explicit dependency
exemptions because they are launched from argument arrays in the gate.
