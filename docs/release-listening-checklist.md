# Release listening checklist

Required before **every release**, performed by the maintainer on the candidate build.
Budget: about eight minutes. Use neutral tasks in a disposable project. Record
commit, OS/browser, transport, devices, date, tester and pass/fail for each item.
Use the configured listening profile. For the idle scene, use auto idle with a
15-second quiet close. Run the separate [platform smoke](distribution.md) too.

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

A failure blocks release. Keep its narrow event range, record the audible symptom
and add a neutral offline replay when the mechanism can be reproduced. Logs do
not prove what was heard. Never replace a failed listening item with a green test.
