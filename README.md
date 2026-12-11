# Open Voice Harness (OVH)

A vendor-neutral, local-first voice harness: talk with your own computer in full
duplex and manage agents by voice.

Status: the Bun runtime foundation is implemented. Audio, real providers, effectful
tools and real agent backends are separate increments.

Use Bun 1.4.5, install `gitleaks` and `oasdiff`, then:

```sh
bun install --frozen-lockfile
bun run check
bun run ovh
```

See [standalone distributions and inactive CI](docs/distribution.md),
[runtime setup and contracts](docs/runtime-contract.md),
[architecture](docs/architecture.md) and [requirements](docs/core-requirements.md).
