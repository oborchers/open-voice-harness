# Security Policy

## Supported versions

Security fixes target the current `main` development line and the latest stable
release. Older versions do not receive separate fixes.
Include the exact version or commit in your report.

## Report a vulnerability privately

In the repository's **Security** tab, select
[**Report a vulnerability**](https://github.com/oborchers/open-voice-harness/security/advisories/new)
to send a private GitHub report to the maintainers. Keep vulnerability details
out of public issues, pull requests, and discussions. Include:

- The affected version or commit, operating system, browser, and transport.
- The expected security boundary and observed behavior.
- The smallest safe reproduction, using fake providers where possible.
- The potential impact and any suggested mitigation.

Remove credentials, private audio, transcripts, profile content, and personal
paths. If sensitive material is essential, explain that first and wait for
guidance before attaching it.

If GitHub's private reporting form is unavailable, use the
[maintainer's contact form](https://www.drborchers.com/en/#contact) to request
a private reporting channel. Keep vulnerability details in the private report.

The project makes no response-time or bounty commitments. Reports and disclosure
are coordinated through the private GitHub advisory.

## Security scope

Relevant areas include project trust, external-content boundaries, agent task
submission and steering, tool permissions, hooks, secret handling, local HTTP
and WebSocket endpoints, WebRTC sessions, subprocesses, and distribution assets.

Project trust is not a shell sandbox. External agent harnesses retain their own
permissions. Review profiles, extensions, hooks, and project configuration
before trusting or running them. Hosted voice and task providers receive the
content sent to them according to the selected profile.
