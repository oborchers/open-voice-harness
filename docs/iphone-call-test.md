# Test calls on an iPhone

Use an authenticated Open Voice Harness instance over HTTPS. Record the iPhone
model, iOS version and build, Chrome version, server commit, Live profile,
network and audio route. Use test phrases and keep one call open at a time.

In Chrome, test the site in a tab. Then use **Share → Add to Home Screen**,
enable **Open as Web App** if offered, and launch the new OVH icon. In each
launch mode test both WebRTC and WebSocket where the selected profile offers
them. Record the browser identifier and observed features for each launch.
Use Safari only as a comparison if a Chrome run fails. A browser identifier
alone does not prove which engine operates a Home Screen app.

## Record each run

1. Open **Settings → Device → Start recording** before starting the call.
   This local test log records the launch mode, browser identifier, chosen
   transport, call state, audio events and recognized test phrases. Use only
   synthetic phrases. The page keeps the last 500 events and clears them on
   reload. Outside iOS, add `?calltest` to the URL to show Device settings.
2. Use **Mark before leaving** before locking the screen or switching apps.
   Close Settings and perform the action. Record the actual lock or switch
   time separately. A page may stop executing before it logs an event.
3. After returning, note what you actually heard and compare it with the
   received words in the log. Record any **Resume audio** prompt and whether
   one tap restored both audio directions with the previous mute setting.
4. Save the log for the run before closing or reloading. Use the existing
   server event log and `ovh report` to correlate microphone telemetry,
   WebRTC reception and energy, WebSocket capture and playback, connection
   loss and provider standby. A running audio context or received media packets
   alone do not prove that the iPhone played an answer.

| Check | Action and result to record |
| --- | --- |
| Foreground | Say “Name three colors.” Interrupt the reply. Verify the first word, audible response and interruption. |
| Lock while speaking | Start a longer answer, lock with the side button and wait five seconds. Say “Stop. Name two cities.” Check for an audible interruption and new reply. Repeat three times. |
| Lock while listening | Lock during silence. Use different phrases after 30 seconds and two minutes in separate runs. Check the first word after each pause and the audible response. Turn off **Keep screen awake during calls** for the separate auto-lock run. |
| App switch | Go to the Home Screen, then to another app for 30 seconds. Speak another test phrase. In Chrome also try switching tabs. Test competing audio and microphone use separately. |
| System controls | Check the lock screen and Control Center during speech, silence and standby. Record whether OVH, its artwork, mute and hang-up appear and work. Check the microphone indicator, then verify capture stops when the call ends. |
| Phone call and route | Decline one incoming call, accept another and hang up. Repeat with Bluetooth, then disconnect it. Check the recovery prompt and prior mute state. |
| Network and relaunch | Switch from Wi-Fi to cellular while locked. In a separate run, quit the Home Screen app and reopen it. Verify the saved conversation remains accessible and microphone capture waits for a new tap. |

The Home Screen WebRTC run needs three successful lock tests, a new reply
after silence and usable audio after an ordinary app switch before it counts
as suitable for everyday use. Wake Lock only delays automatic locking while
the page is visible. The Media Session API supplies OVH metadata and call
actions to browsers that support them. The operating system chooses when to
show them. These checks require the physical iPhone and the reachable test
instance.
