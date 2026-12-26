# Voice recovery acceptance

The automated gate uses free scripted providers and virtual time. It proves
protocol behavior, generation fencing and bounded resource use.
It does not prove acoustic continuity, mobile background operation or hardware
latency. No paid Live run was used for this change.

## Automated checks

Run `bun run check` with Bun 1.4.5. The check includes:

- A resume keeps the call, replaces the provider session with the saved history
  and fences the replaced browser.
- After a drop that cut something off, the model is asked to go on. A gap of
  `recovery.briefAfterSeconds` (default 60) or more uses the brief profile line.
- Concurrent lease claims, takeover notification and stale client fencing.
  SQLite reopen retains token digests, roles and cumulative provider time.
- Provider expiry, transport failures, three bounded retries and timer cleanup.
  Ten renewals share one provider-time budget. Near-future expiry is spaced
  and capped. Unchanged state does not consume periodic append tokens. Context pressure refreshes state
  without inventing an engine-switch event.
- Browser reconnect without recreating capture or loading another detector.
  A takeover ends the old client without reconnecting.

## Owner test on a foreground laptop

Start the German example on loopback with `bun run ovh --profile german`.
Supply the provider credential to the server through its environment. Never copy
a credential into a profile or browser. Keep each paid session short. End it explicitly after each group.

1. Start once and ask a short question. Interrupt the reply. Confirm that the
   microphone still works and that the reply stops locally.
2. During a reply, set the browser tab offline in developer tools. Confirm that
   `/v1/audio` actually closes. Keep the interruption near three seconds. Restore
   it without pressing Start. Confirm lost/restored tones and that the model takes
   up the cut-off sentence again. Check for repeated or missing words.
3. Disconnect during a reply for at least sixty seconds and restore it. Confirm
   that the model first says in one sentence what it was about, and reports the
   current state. Gaps count toward the time limit.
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

Standby, local speech wake, wake latency and message wake have
a separate [acceptance recipe](voice-idle-acceptance.md). Optional browser login belongs to the
separate authentication increment. This test makes no claim about those paths.
