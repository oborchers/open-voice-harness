# Security Policy

## Supported versions

Security fixes target the current `main` development line and the latest stable
release when one is available. Older versions do not receive separate fixes.
Include the exact version or commit in your report.

## Report a vulnerability privately

Do not disclose a suspected vulnerability in a public issue, pull request,
discussion, or other public channel. Use GitHub Private Vulnerability Reporting:

<https://github.com/oborchers/open-voice-harness/security/advisories/new>

Select **Report a vulnerability** and include:

- The affected version or commit, operating system, browser, and transport.
- The expected security boundary and observed behavior.
- The smallest safe reproduction, using fake providers where possible.
- The potential impact and any suggested mitigation.

Remove credentials, private audio, transcripts, profile content, and personal
paths. If sensitive material is essential, explain that first and wait for
guidance before attaching it.

If the private reporting button is unavailable, open a public issue containing
no vulnerability details and ask the maintainer to enable a private reporting
channel. This policy does not enable that repository setting.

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
