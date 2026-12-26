# Test calls on an iPhone

This checklist has not been completed in full. A maintainer checked part of it
on 2026-12-19 on a physical iPhone in Safari, with GPT-Live over WebRTC. The
tested builds `aae29642` and `b04dfcd7` came shortly before the v0.10.0 tag:

- A conversation with a spoken interruption
- An automatic reconnect after a few seconds in airplane mode
- A photo with text and a photo without text during a call
- The hangup tone with the phone in silent mode
- A notice left between two calls, read once at the start of the next call

Still open are Chrome, the Home Screen launch, Gemini Live, the lock
screen, Bluetooth and switching between apps.

Use an authenticated Open Voice Harness instance over HTTPS. Record the release
tag or exact commit of the build you use. Get approval before starting a call that can incur
provider charges. Use synthetic phrases and keep one call open at a time.

In Chrome, test the site in a tab. Then use **Share → Add to Home Screen**,
enable **Open as Web App** if offered, and launch the new OVH icon. In each
launch mode test GPT-Live and, where configured, Gemini Live, both
over WebRTC. Record the browser identifier and observed features for each launch.
Use Safari as a comparison if a Chrome run fails. Record the Home Screen launch
mode and browser identifier separately.

## Check the device before calling

1. Open **Settings → Device**. Tap **Test microphone**, speak and check that
   **Input level** responds. Stop the microphone test.
2. Tap **Play test sound**. Record whether you hear it and on which output.
   If the browser manages the output, use the system audio controls. Both tests
   run locally without starting a call.
3. Under **Call test log**, tap **Start recording** before calling. Outside iOS,
   add `?calltest` to the URL to show the log. **Device** is available without
   that flag. The log keeps the last 500 events until you clear it or reload.

## Check the call on the phone

Open an older test conversation from the list and check that its transcript is
visible. If the test account is empty, choose **New conversation**, then
**Start conversation**. Say “For our sample, we chose teal,” confirm that the
decision appears in the transcript, then end the call. Reopen that conversation
from the list. Tap the phone key in the message field and refer aloud to the early decision
without repeating it. Record whether the answer uses that context.

In **Current call**, tap **Open call view** to open the full-screen view.
Verify that **Mute**, **Unmute**, **Interrupt**, **History** and **End call**
are reachable. Check whether mute blocks speech and unmute restores it.
Use **History** to return to the transcript during the call. Reopen
**Settings → Device** with the microphone unmuted. Expect the local test to be
disabled with **End the call before testing the microphone.** Record any
misleading **Microphone off** label. Return to the call for the checks below.

Use **Mark before leaving** in the log before locking the screen or switching
apps. Return to the call before performing the action and record the actual time.
After returning, note what you heard and compare it with the test words in the
log. Record any **Resume audio** prompt and whether one tap restores both audio
directions with the previous mute setting.

| Check                | Action and result to record                                                                                                                                                                                                                                                                            |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Foreground           | Say “Name three colors.” Interrupt the reply. Verify the first word, audible response and interruption.                                                                                                                                                                                                |
| Lock while speaking  | Start a longer answer, lock with the side button and wait five seconds. Say “Stop. Name two cities.” Check for an audible interruption and new reply. Repeat three times.                                                                                                                              |
| Lock while listening | Lock during silence. Use different phrases after 30 seconds and two minutes in separate runs. Check the first word after each pause and the audible response. Turn off **Keep screen awake during calls** for the separate auto-lock run if the setting appears.                                       |
| App switch           | Go to the Home Screen, then to another app for 30 seconds. Speak another test phrase. In Chrome also try switching tabs. Test competing audio and microphone use separately.                                                                                                                           |
| System controls      | Check the lock screen and Control Center during speech, silence and standby. Record whether OVH, its artwork, mute and hang-up appear and work. Check the microphone indicator, then verify capture stops when the call ends.                                                                          |
| Phone call and route | Decline one incoming call, accept another and hang up. Repeat with Bluetooth, then disconnect it. Record the input and output routes, what you hear, any recovery prompt and the previous mute state.                                                                                                  |
| Network and relaunch | Switch from Wi-Fi to cellular while locked. Record whether the call reconnects, how long audio drops out and whether the same call ID returns. In a separate run, quit the Home Screen app and reopen it. Verify the saved conversation remains accessible and microphone capture waits for a new tap. |

During an approved Gemini Live run on the loudspeaker, record whether speech
interrupts the reply as intended. Note any clipped words or false interruption.
If you hear an unintended interruption, finish the rest of the checks first.
End the call, set Gemini Live **Start sensitivity** to **Low** under **Turn
detection**, then start a new approved call with that setting in effect.
Repeat the same sentence on the loudspeaker and record the difference.

## Check mute and unmute without a provider call

This probe needs no paid call. Use the call test log from **Settings → Device**
and a call view that does not reach a provider, or a test profile approved for it.

1. Under **Call test log**, tap **Start recording**. Start a call and wait for
   **Listening**.
2. Tap **Mute**, wait five seconds, then tap **Unmute**. Do not tap
   **Resume audio** at any point.
3. Pass: the call view returns to **Listening** without **Audio paused** and the
   **Resume audio** button, and speech reaches the call again after one tap on **Unmute**.
4. In the log, find two **microphone mute** events with `muted=true` and
   `muted=false`. Each holds `audio.paused`, `audioSession.state` and
   `context.state`. Record them with any **audio session** and
   **audio recovery** events that follow.
5. Fail: **Audio paused** appears after unmute, or the microphone key flips between
   **Mute** and **Unmute**.

## Check the hang-up sound and the next call

The page is free as soon as you hang up, while the hang-up sound still plays. Capture
is silenced at once. The microphone tracks, the peer connection and the audio
context are released after the sound, because an iPhone that releases the
microphone first plays the sound quietly or not at all.

1. Under **Call test log**, tap **Start recording**. Start a call, wait for
   **Listening**, then tap **End**.
2. Pass: the call bar is gone at once, you hear the whole hang-up sound, also with
   the phone in silent mode, and the microphone indicator of iOS goes out after the
   sound, about two seconds after the tap.
3. Start a call, tap **End** and tap **Start call** during the sound. Pass: the
   sound stops, the new call connects and you can hear and be heard.
4. Open an audio file under **Texts and files**. Start a call, tap **End** and tap
   play during the sound. Pass: you hear the whole hang-up sound and the file plays
   through the speaker.

## Check the first words of a call that goes to the background

This needs a physical iPhone and an approved call that reaches a provider.

1. Start a call and at once switch to another app, before the connection sound.
   Stay there until the first answer is over, or let the assistant greet first.
2. Pass: you hear the first word of the first answer.
3. Repeat it and lock the screen instead of switching the app.
4. In the server's session log, find the first reception report with `soundMs` and
   record its `silentTrack`. Fail: a missing first word, or any value but `playing`.

## Check the sound key without a provider call

This probe needs no paid call. Use the call test log from **Settings → Device**.

1. Under **Call test log**, tap **Start recording**. Start a call and wait for
   **Listening**. Let the assistant speak, for example with the test sentence of the
   previous section.
2. While it speaks, tap **Turn sound off**. Pass: the speech stops being audible at
   once on the speaker, the sound key reads **Sound off** and is pressed, no status
   line appears, and the microphone key still reads **Mute**. Tap **Turn sound on**: later speech is audible.
3. Turn the sound off again and tap **Mute**, then **Unmute**. Pass: both keys show
   their state, nothing moves, and unmuting leaves the sound off.
4. Lock the screen and unlock it with the sound off. Pass: the sound is still off and
   **Resume audio** appears only when **Audio paused** appears. Tapping **Resume audio**
   does not turn the sound on.
5. In the log, find `sound` events with `off=true` and `off=false`. Fail: **Audio paused**
   appears after turning the sound off or on, or the microphone state changes.

## End the iPhone call from a computer and call again

1. On the iPhone, return to **Current call** and tap **Open call view**.
   Leave the call view open. While the call is running, sign in as the same
   operator on the computer. In **Current call**, match the conversation title, device and
   duration to the phone call. In the browser’s developer tools, use the
   Network panel to read the call ID and conversation ID in the signed-in
   `GET /v1/call` response.
2. On the computer, choose **End call** for that call. Confirm that
   `POST /v1/call/{callId}/end` for the recorded call ID returns
   `{"ended": true}`. Check for `{"call": null}` in a fresh status response. Check that the iPhone stops capture and shows **Call ended** in
   the call view. Look for **The call ended.** Correlate
   the end time with the server events for the
   provider connection. Record a close observation such as `live.closed`, or
   mark closure unconfirmed if you only have `provider.close_requested`.
3. On the computer, open the same conversation from the list and verify the
   earlier transcript. Tap the phone key in the message field to start a new call.
   Confirm the same conversation ID and a new call ID. Refer to the early
   decision again and check that the new exchange appears in that transcript.
4. End that call. On the computer, choose **New conversation**, then **Start
   conversation**. Speak a different test phrase. Check for a different
   conversation ID and a separate transcript without the earlier decision or
   exchanges. End the test call.

See the [call-control contract](runtime-contract.md#browser-voice-client) for the call
status and targeted end operations.

## Save a short record for each run

Copy the **Call test events** before reloading or closing the page. Use the
server event log and `ovh report` to correlate microphone telemetry, received
audio, connection loss and provider standby. Record actual playback separately
from audio context or packet activity.

- Date and run type (physical iPhone or simulation)
- iPhone model, iOS version and build, browser version and identifier, tab or
  Home Screen launch, computer browser if used
- HTTPS access and sign-in method, tested release tag or commit, Live profile,
  provider/model
- Network and audio routes, local input level and test sound result
- Steps tried, test words heard, audible gaps or clipped words, mute and
  full-screen controls, reconnect or return result and recovery time
- Desktop title/device/duration, original and next call IDs, conversation IDs,
  transcript and separate conversation result
- End time, server end response and provider closure evidence, phone capture
  and call state, log reference and unresolved failures

For everyday use, the Home Screen WebRTC run needs three successful lock tests,
a new reply after silence and usable audio after an ordinary app switch.
Wake Lock delays automatic locking while the page is visible. Record which
lock-screen controls the operating system actually shows.
Simulated browsers can check the interface, routing and provider closure with
test devices. Lock-screen behavior, Bluetooth and audible output need evidence
from a physical iPhone.

## Start of playback

iOS Safari starts its audio output only when sound first reaches a media element,
and the sound of that moment is lost. A provider that sends no audio before its
first answer loses the start of that answer.

Measured on 2026-12-26 on an iPhone with iOS Safari 27.2, microphone on, with the
web app's RTC media path and a local peer in place of the provider. The peer sent
no packet and then a known sequence of tones. A second device recorded the
loudspeaker. Each setup was a new connection. The loudspeaker values are the
milliseconds missing at the start, one per connection, in steps of 40 ms:

| Setup                                                            | Missing at the loudspeaker |
| ---------------------------------------------------------------- | -------------------------- |
| Without a silent track                                           | 800, 800, 800              |
| Silent track on an element of its own, as the web app does       | 0, 0, 0, 0                 |
| The same, voice element muted until the first sound              | 80, 80, 80, 120            |
| Silent track in the voice element, muted until the first sound   | 80, 80, 120                |
| Control: the peer sends silence first                            | 0                          |
| Calibration: silence first, then 400 ms of the sequence left out | 400                        |

800 means that none of the tones of the first 0.8 s were heard. The
`MediaRecorder` on the received track had the whole sequence in every call, so
the loss is after reception. The Web Audio meter on that track missed 280 ms
without a silent track and nothing with one. Desktop WebKit does not show the
loss at the loudspeaker, so the desktop tests cannot show it.

The web app therefore plays a silent track on an element of its own for as long as
a call lasts ([`rtc-silence.ts`](../apps/web/platform/rtc-silence.ts)). It starts
in the tap that starts the call. It plays again after a pause, after a change of
the page's visibility and when the audio context returns. The voice element is
muted after an interruption, and WebKit stops the tracks of a muted element
([`updateRenderer`][webkit-update-renderer]). In the measurement a silent track
in the voice element lost as little after muting as one of its own, so muting is
no proven reason for the separate element.

On the same day, three calls with Gemini Live over WebRTC on the iPhone, with the
silent track: the first word of the first answer was heard in each, interrupting
worked and so did a request to another session. This was heard by ear, not
recorded.

On 2026-12-26 the first words were missing once with the page hidden from shortly
after the server's greeting until after the first answer. The answer was received
in full. The silent track then started only with the media connection, so probably
while the page was hidden. What WebKit's source says about that:

- A page that is hidden suspends an element that is not yet audibly playing
  ([`visibilityChanged`][webkit-visibility]). The cause on the phone is not proven,
  but this rule would leave the silent track paused.
- `play()` on an element with a media stream is not refused because the page is
  hidden ([hidden page rule][webkit-hidden-play]), and a page that captures may
  call it without a tap ([permission][webkit-capture-play]). So the track can be
  started again from the background.
- An app in the background interrupts video and Web Audio, not an audio element
  ([iOS restrictions][webkit-ios-restrictions]).

The microphone is also taken off the sender for a moment before the first sound.
The capture stays on meanwhile, and calls with the first word heard did the same.

The call's reception report names the state of the silent track at the first sound
of each answer as `silentTrack`.

Not measured: muting after sound has already played, a lock screen, another app's
audio and Bluetooth.

[webkit-visibility]: https://github.com/WebKit/WebKit/blob/68717c460405b4499a2c9317aa4be7b2ded8bb80/Source/WebCore/html/MediaElementSession.cpp#L317-L353
[webkit-hidden-play]: https://github.com/WebKit/WebKit/blob/68717c460405b4499a2c9317aa4be7b2ded8bb80/Source/WebCore/html/MediaElementSession.cpp#L1258-L1275
[webkit-capture-play]: https://github.com/WebKit/WebKit/blob/68717c460405b4499a2c9317aa4be7b2ded8bb80/Source/WebCore/html/MediaElementSession.cpp#L508-L515
[webkit-ios-restrictions]: https://github.com/WebKit/WebKit/blob/68717c460405b4499a2c9317aa4be7b2ded8bb80/Source/WebCore/platform/audio/ios/MediaSessionManagerIOS.mm#L89-L91
[webkit-update-renderer]: https://github.com/WebKit/WebKit/blob/68717c460405b4499a2c9317aa4be7b2ded8bb80/Source/WebCore/platform/mediastream/AudioTrackPrivateMediaStream.cpp
