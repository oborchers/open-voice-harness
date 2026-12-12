# Voice recovery acceptance

The automated gate uses free scripted providers and virtual time. It proves
protocol behavior, generation fencing, sample order and bounded resource use.
It does not prove acoustic continuity, mobile background operation or hardware
latency. No paid Live run was used for this change.

## Automated checks

Run `bun run check` with Bun 1.4.5. The check includes:

- Resume within five seconds, retaining the provider and trimming PCM at a
  played cursor inside a segment. Replayed frames use the new client generation.
- Gaps beyond five seconds, at sixty seconds and beyond the 120-second grace
  period. Old output becomes interrupted. Reentry uses profile text.
- Concurrent lease claims, takeover notification and stale client fencing.
  SQLite reopen retains token digests, roles and cumulative provider time.
- Provider expiry, transport failures, three bounded retries and timer cleanup.
  Ten renewals share one provider-time budget. Near-future expiry is spaced
  and capped. Unchanged state does not consume periodic append tokens. Context pressure refreshes state
  without inventing an engine-switch event.
- Browser reconnect without recreating capture or loading another detector.
  The browser requests the actual played cursor from the AudioWorklet.
  A takeover ends the old client without reconnecting.

## Owner test on a foreground laptop

Use the existing secret-provider launch instructions in
`experiments/feasibility-gate/OWNER-TEST.md`. Never copy a credential into a
profile or browser. Select `examples/german/profile.toml` and run the voice client
on loopback. Keep each paid session short. End it explicitly after each group.

1. Start once and ask a short question. Interrupt the reply. Confirm that the
   microphone still works and that the reply stops locally.
2. During a reply, set the browser tab offline in developer tools. Confirm that
   `/v1/audio` actually closes. Keep the interruption near three seconds. Restore
   it without pressing Start. Confirm lost/restored tones and sentence continuation.
   Check for repeated or missing words. Repeat once with about five seconds.
3. Disconnect for ten seconds. Restore it. Confirm the gap announcement and that
   the old reply does not replay. Then test a gap of at least sixty seconds.
   Confirm the spoken reentry and current state. Gaps count toward the time limit.
4. Open another tab and press Start there. Confirm that it takes over. The old
   tab must end with `taken_over` and stay stopped. A stale tab must not play audio.
5. For a separate bounded run, set `maxSessionSeconds = 15` in the test profile’s adapter block.
   Confirm the profile's limit announcement and automatic closure. Confirm that
   only an explicit Start opens a new paid session. End it immediately.

Turning off Wi-Fi on a loopback host tests provider loss, not the client link.
If the browser keeps its existing socket open while offline, do not count that
trial as a client disconnect. Use a client-link fault proxy for that case.

Record browser, audio device, gap length, repeated/missing words and the test
result. Report actual provider seconds from usage events where available.
Unknown usage remains unknown. Browser suspension may require a new gesture;
that device limitation is not an ordinary network-reconnect success.

## Follow-up acceptance

Standby, local speech wake, onset retention, wake latency and message wake have
a separate [acceptance recipe](voice-idle-acceptance.md). Optional browser login belongs to the
separate authentication increment. This test makes no claim about those paths.
