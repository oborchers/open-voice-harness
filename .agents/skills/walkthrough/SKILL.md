---
name: walkthrough
description: Guide an explicitly requested Open Voice Harness walkthrough for a worktree or branch, pull request, commit range, or the whole repository and its roadmap. Show one verified step at a time in the real web app when possible. A status question alone never starts a walkthrough.
---

# Walkthrough

Prepare the full agenda privately and show only the current step. Use this
skill when explicitly invoked or directly asked for a walkthrough. A request
to prepare one ends with preparation. Wait for a separate request to start.
An explicit request to start after a milestone is a start request. Keep it
pending and begin when the specified work and end revision are verified.

Keep the walkthrough read-only outside its own demo resources. Builds and
disposable test state are allowed. Leave source, repository documents, pull
requests, settings, and existing installations untouched.

## Establish the source and what actually shipped

Resolve the scope from the request and conversation. Ask one focused question
only if the scope remains ambiguous. Read the applicable repository
instructions and record the baseline, selected end, checkout, and evidence.

| Scope                        | Resolve and inspect                                                                                                                                                                                                                                                                                                                                           |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Worktree or branch           | Identify the branch and its intended upstream base. Record the merge base with that upstream, the head, and the staged, unstaged, and relevant untracked changes separately.                                                                                                                                                                                  |
| Pull request                 | Read the repository, base, head, state, and merge commit from the hosting service. Resolve the exact comparison and inspect the whole diff. For a merged PR, identify both the reviewed head and the integrated revision and say which one is shown.                                                                                                          |
| Commit range                 | Resolve both supplied endpoints to full hashes and inspect the intervening history and full diff. For a three-dot comparison, record the merge base used by the diff.                                                                                                                                                                                         |
| Whole repository and roadmap | Use the requested roadmap or milestone as input. Record the starting release or commit and the verified end revision. Read the changes across that span, then inventory the full product at the end, including capabilities that predate the baseline. If the roadmap is unavailable, state that gap and ask for the source before claiming roadmap coverage. |

Use Git history, actual diffs, docs, and tests at the selected revision.
Map roadmap promises to implementation evidence and record open or deferred
work. Track each applicable state independently:

- Local changes are changes in the selected checkout. Record its full commit
  hash plus the local delta and check that neither changed before showing it.
- Integrated work is reachable from the fetched upstream target branch.
  For squash merges, check the service's merge record and the integrated diff.
- Published work is present in a verified release or artifact. Resolve its tag
  to a commit and check the relevant history or artifact provenance.
- Installed work is evidenced on the specific installation by its provenance
  or a verified artifact digest. If that evidence is unavailable, mark it unknown.

A checkout can report the same version string as an earlier release. Record
the release tag's commit (for example, `git rev-parse 'vX.Y.Z^{commit}'`) and
the demonstrated commit (`git rev-parse HEAD`). Use Git and build provenance
to explain any differences. A version label, update badge, or pull request
description alone establishes neither the demonstrated code nor what is installed.

## Freeze the private agenda

Group steps by what a person can do, observe, recover, or operate. For the
whole repository, trace a complete journey and cover the supporting
infrastructure and verification:

- Start and configure a local installation. Show how a user chooses a voice
  provider and model, and how the checkout's setup verifies the first exchange.
- Speak, interrupt, reconnect, and hang up. Show which state belongs to the call
  and which survives in conversation history, including a return by text.
- Delegate work, apply permissions, and recover the original result. Include
  tools, agent backends, notices, questions, and delivery across conversations.
- Inspect configuration, limits, usage, and recovery. Trace what the browser,
  server, core, provider and agent adapters, and persistent store each own.
- Run, update, and verify an installation. Cover relevant access boundaries,
  operational infrastructure, protocol contracts, packaging, and checks.
  Use `README.md`, `docs/architecture.md`, `docs/distribution.md`,
  `docs/test-strategy.md`, and the checkout's actual tests and CI.

Adapt the agenda to verified capabilities and the supplied roadmap. Each
step needs an outcome, evidence, and a classification as visible behavior or
explanation. Record which steps can be shown offline and where only a fixture
or code explanation is available. If new evidence changes the agenda
materially, explain why and re-freeze it with the revised count.

For the full tour, use these starting points to demonstrate backend behavior
with local fixtures. Verify the cases at the selected revision.

| What the user can do                               | Where to verify it                                                                                                                                                                               |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Keep work in conversation A while calling in B     | `tests/integration/conversations.test.ts` checks the result stays in A across voice switches.                                                                                                    |
| Choose a working folder for a job                  | `tests/integration/agent-working-folder.test.ts` checks the submitted directory, permissions, and recovery after restart.                                                                        |
| Hang up and come back for an update                | `tests/integration/conversations.test.ts` checks hangup preserves work. `tests/integration/conversation-updates.test.ts` exercises recall of saved updates.                                      |
| Receive a notice and answer a question             | `tests/integration/neutrality.test.ts` checks notice delivery and question settlement through the example's local connections.                                                                   |
| Inspect usage and turn on a cost warning           | `tests/integration/direct-usage.test.ts` checks accounting across restart. `tests/integration/cost-warnings.test.ts` checks opt-in settings and period totals.                                   |
| Find an earlier conversation and recover its files | `tests/integration/conversation-search.test.ts` searches while another call runs. `tests/browser/conversation-export.test.ts` checks scoped history, file references, and export in the browser. |

## Prepare a visible local demonstration

Use the real web app from the exact selected checkout. For committed sources,
prefer a detached worktree at the recorded hash in a unique temporary
directory. For local changes, use the matching checkout with those changes
present. Preserve user edits and existing build outputs. If the exact source
cannot be built without altering them, pause and explain the blocker. Verify
the source again before starting. Never substitute an installed `ovh`.

Read `examples/offline/README.md`, its configuration, and
`tests/integration/neutrality.test.ts` at that revision. Use the repository's
Bun version and the selected checkout's documented build and launch options.
For revisions with the offline example below, run from the selected checkout
root in a dedicated shell that will remain available for cleanup:

```sh
walk_source="$(pwd -P)"
walk_bun="$(command -v bun)"
"$walk_bun" install --frozen-lockfile &&
  "$walk_bun" run build
```

Continue only after the build succeeds. The source entry point finds the
built web assets in that checkout. Keep the demo home and working files
outside it. Start the server with an empty environment apart from the
temporary paths and the executables required by the example:

```sh
walk_root="$(mktemp -d "${TMPDIR:-/tmp}/ovh-walkthrough.XXXXXXXX")" || exit 1
walk_home="$walk_root/config"
walk_work="$walk_home/profiles/offline"
mkdir -p "$walk_home/profiles" "$walk_home/state" "$walk_root/os-home" \
  "$walk_root/tmp" "$walk_root/xdg-config" "$walk_root/xdg-data" \
  "$walk_root/xdg-cache" "$walk_root/xdg-state" || exit 1
cp -R "$walk_source/examples/offline" "$walk_work" || exit 1
cp "$walk_work/AGENTS.md" "$walk_work/hooks.toml" "$walk_work/mcp.toml" "$walk_home/" || exit 1
printf 'enabled = false\n' > "$walk_home/state/update-check.toml" || exit 1
(
  cd "$walk_work" || exit 1
  exec env -i HOME="$walk_root/os-home" TMPDIR="$walk_root/tmp" \
    XDG_CONFIG_HOME="$walk_root/xdg-config" XDG_DATA_HOME="$walk_root/xdg-data" \
    XDG_CACHE_HOME="$walk_root/xdg-cache" XDG_STATE_HOME="$walk_root/xdg-state" \
    PATH="$(dirname "$walk_bun"):/usr/bin:/bin" \
    "$walk_bun" "$walk_source/apps/cli/index.ts" --home "$walk_home" \
    --profile offline --host 127.0.0.1 --port 0 --no-open
) > "$walk_root/server.log" 2>&1 &
walk_pid=$!
```

Record the canonical temporary paths, server PID, command and start time.
Read the browser URL from `server.log` and check its `/healthz` on loopback.
The temporary update preference disables the release lookup on revisions
with that setting. Verify it is disabled before showing the Updates page.
For other revisions, verify the equivalent behavior in source before opening
any screen that might make an external request.

Open the printed URL in a dedicated visible browser with a fresh profile or
isolated context. Record the owned browser and context or tab handles. Use
synthetic files, prompts, protocol events, and, for call controls, a synthetic
microphone where available. Use only the copied profile, the fake live adapter,
and the example's local MCP and ACP peers. Do not use any existing session,
account, API key, real provider, agent, or user's files. If the browser or
selected fixture cannot be prepared, pause that step and name the blocker.

Prepare the actual screen before describing it and keep it available for
inspection. Point out the status before attachment, while connected, and after
hangup when showing a call. A health check proves the server is reachable.
Browser call controls and voice status show attachment, readiness, or hangup.
The fake adapter cannot recognize speech or generate speech. A transcript or
audio injected by a test shows a simulated event. A real spoken answer to a
spoken question would require evidence of the question being recognized and
the corresponding audible reply. Leave that claim unverified in an offline
walkthrough. For unsupported scenes, explain the verified result and its
limits using the relevant test or source.

## Keep the pace

Present a single step of about 100 to 250 words. Start with `n/N` and its title.
Explain the outcome and why it matters. For a visible step give one thing to
try and the expected result, including what persists when relevant. Cite the
source or observation that supports the claim.

- Advance only when the entire reply is one `next` or `weiter`, ignoring case,
  surrounding whitespace, and surrounding punctuation. `Weiter!` and
  `Next.` advance. `next please`, `weiter, was ändert sich?`, and a question
  about the word `next` stay on the current step.
- Answer other replies on the current step. A status request neither starts
  nor advances a walkthrough. Give the current position if one is active.
- Keep future titles private and do not offer skip or overview controls.
  End non-final steps with “Say next.” or “Sag weiter.” in the user's language.
- At a final visible step, keep the view open. Say that the next standalone
  advance finishes the walkthrough and cleans up. For a final explanation,
  clean up before sending the final response and close with the result.
  An explicit stop or abandonment also triggers cleanup.

## Clean up owned resources

1. Close only the browser context, tabs, or dedicated browser instance
   recorded for the walkthrough. Stop only the recorded server and any
   walkthrough-owned peers still running. Check each live PID against its
   recorded launch and start time before sending a normal termination signal.
   Wait for exit and verify the local listener is down before deleting state.
2. Resolve and verify the exact temporary paths against the creation record.
   Remove only walkthrough-owned state, profiles, and artifacts. Keep any
   existing user browser profile, home, worktree, process, and service intact.
   Never use a glob, unresolved shell variable, or broad parent as a target.
3. For a walkthrough-created detached worktree, verify the path, recorded
   `HEAD`, and empty `git status --porcelain --untracked-files=all`. Remove
   it with ordinary `git worktree remove`, without force. Remove its
   temporary parent only if empty. Keep reused worktrees and report their
   final state. If ownership, checkout state, or exit cannot be confirmed,
   retain the affected resource and report its identifier and reason.

Report the evidence and its limits, what stopped, and anything retained.
End with “Walkthrough complete.” or its equivalent in the user's language.
