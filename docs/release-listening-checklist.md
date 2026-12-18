# Release listening checklist

## Decide whether to listen

Review the changes since the last release. Start with the automated gate,
including offline audio replays, and always run the [platform smoke](distribution.md).
Request a maintainer listening check only when a specific change or reported
regression could affect what a person hears and an automated check leaves
that question open. The version number alone does not determine the risk.

| Change and remaining question                                                                                                          | Candidate check                                                                                   |
| -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Documentation, settings layout, transcript attribution, packaging, cost accounting or server deadlines with verified state transitions | Record why automated evidence is sufficient. Skip listening unless there is an audible symptom.   |
| Playback buffering, sample rate or a new audio transport                                                                               | Check the affected path for clicks, delay and missing speech.                                     |
| Echo cancellation, microphone routing, ducking or interruption                                                                         | Use the affected device and reproduce the relevant speaker, switch or interruption scene.         |
| A report of unwanted speech, a missing spoken result or a clipped wake-up                                                              | Reproduce that sequence on the affected provider if a replay cannot establish the audible result. |

For example, test a new idle deadline with a controlled clock. If the change
also affects the first syllable after wake, listen to the wake scene.

## Select the smallest useful check

Record the candidate commit and either the reason for skipping listening or
the precise question, selected scene and expected sound. Run only the scenes
needed to answer that question. A full pass is reserved for an audio change
that puts every scene at risk. Use neutral tasks in a disposable project.
Record OS, browser, transport, devices, date, tester and pass/fail for each
selected scene. For the idle scene, use auto idle with a 15-second quiet close.

- [ ] Start and ask a short question. Hear one clear answer without clicks or a growing playback delay.
- [ ] End, start again and stay silent. Repeat after ending on a user question. Hear no unsolicited answer.
- [ ] Interrupt a long answer by speaking. Output stops promptly. The reply to the interruption becomes audible after speech ends.
- [ ] Cough and clear your throat during an answer. Speech recovers without a persistent mute or an invented user request.
- [ ] Ask for a short web search and stay silent. No standby or lost result occurs while the provider is working.
- [ ] Start an agent task and stay silent for over 20 seconds. The configured idle policy remains usable and the result arrives through the back channel.
- [ ] Ask by voice which tasks are running. Cancel one disposable task by voice, confirm its exact target and verify its final status.
- [ ] Switch microphone and output device during the session. Capture and playback recover without reloading or a persistent mute.
- [ ] Use speakers at normal volume. Check echo, interruptions and recovery from coughs without a headset.
- [ ] With all work finished, wait over 15 seconds. Hear the configured idle cue, observe provider closure, then wake by speaking and hear a reply.

A failed selected scene blocks release. Keep its narrow event range, record the audible symptom
and add a neutral offline replay when the mechanism can be reproduced. Logs do
not prove what was heard. Never replace a failed listening item with a green test.
