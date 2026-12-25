/**
 * Lost connections on an iPhone, end to end: the browser client, the phone's audio rules from
 * WebKit, the server relay and a simulated clock. A case that is still broken is an expected
 * failure that names its ticket. It turns red once the ticket fixes it; make it a plain test then.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { providers, recoveryFixture } from './call-recovery-fixture';

type Fixture = ReturnType<typeof recoveryFixture>;

/** What the acceptance asks for: the call continues and nothing waits for a tap. */
const talking = {
  phase: 'active',
  resumeButton: false,
  microphone: 'active',
  sending: true,
  hearing: true,
  provider: true,
} as const;

/** The network changes: the socket ends at once, the media connection notices later. */
async function changeNetwork(f: Fixture): Promise<void> {
  f.net.online(false);
  await f.run(500);
  f.peer.change('disconnected');
  f.net.online(true);
  await f.run(5000);
}

describe.each(providers)('$name', (provider) => {
  let f: Fixture;
  // A hook's failure is never an expected failure, so a broken setup cannot pass for a known gap.
  beforeEach(async () => {
    f = recoveryFixture(provider.live());
    await f.start();
    expect(f.conversation()).toEqual(talking);
  });
  afterEach(() => f.done());
  const spoken = (f: Fixture) => f.live.injected.filter(({ mode }) => mode === 'spoken');

  test('the socket goes first: the call continues without a tap', async () => {
    await changeNetwork(f);
    expect(f.peers).toBe(2);
    expect(f.conversation()).toEqual(talking);
    expect(f.sounds.at(-1)).toEqual({ name: 'restored', audible: true });
  });

  test('the media connection goes first: the call continues without a tap', async () => {
    f.peer.change('disconnected');
    // The page gives a silent media connection ten seconds before it reconnects.
    await f.run(12_000);
    expect(f.peers).toBe(2);
    expect(f.conversation()).toEqual(talking);
    expect(f.sounds.at(-1)).toEqual({ name: 'restored', audible: true });
  });

  test.each([
    ['before the new media offer', 'rtc.offer_requested'],
    ['before the new media answer', 'webrtc_answer'],
  ])('a second drop %s still ends in a running call', async (_moment, message) => {
    f.net.state.lose = [message];
    await changeNetwork(f);
    await f.run(10_000);
    expect(f.net.state).toMatchObject({ lose: [], connections: 3 });
    expect(f.conversation()).toEqual(talking);
  });

  test('a welcome that is lost twice does not end the call', async () => {
    f.net.state.lose = ['"type":"welcome"', '"type":"welcome"'];
    await changeNetwork(f);
    await f.run(20_000);
    expect(f.net.state.lose).toEqual([]);
    expect(f.conversation()).toEqual(talking);
  });

  test('a connection that just returned is not replaced', async () => {
    f.phone.visible(false);
    await f.run(6000);
    f.net.state.stalledChecks = true;
    f.net.online(false);
    f.net.online(true);
    await f.run(100);
    const connections = f.net.state.connections;
    f.phone.visible(true);
    await f.run(10_000);
    expect(f.net.state.connections).toBe(connections);
    expect(f.conversation()).toEqual(talking);
  });

  test('a connection that died behind a locked screen is still replaced', async () => {
    f.phone.visible(false);
    await f.run(6000);
    f.net.state.stalledChecks = true;
    const { connections } = f.net.state;
    f.phone.visible(true);
    await f.run(10_000);
    expect(f.net.state.connections).toBe(connections + 1);
    expect(f.conversation()).toEqual(talking);
  });

  test('traffic during the check keeps the connection', async () => {
    f.phone.visible(false);
    await f.run(6000);
    f.net.state.stalledChecks = true;
    const { connections } = f.net.state;
    f.phone.visible(true);
    await f.run(1000);
    f.live.say('assistant', 'Still here');
    await f.run(10_000);
    expect(f.net.state.connections).toBe(connections);
    expect(f.conversation()).toEqual(talking);
  });

  test('audio that the phone frees late resumes without a tap', async () => {
    f.net.online(false);
    await f.run(500);
    f.phone.interrupt();
    f.net.online(true);
    await f.run(3000);
    // No connection sound while nothing can be heard.
    expect(f.sounds.filter(({ name }) => name === 'restored')).toEqual([]);
    f.phone.endInterruption();
    await f.run(10_000);
    expect(f.conversation()).toEqual(talking);
    expect(f.sounds.at(-1)).toEqual({ name: 'restored', audible: true });
  });

  test('a microphone that ended during a drop returns without a tap', async () => {
    f.net.online(false);
    await f.run(500);
    f.phone.endCapture();
    f.net.online(true);
    await f.run(10_000);
    expect(f.conversation()).toEqual(talking);
  });

  // DR-1987: a resumed WebRTC call counts as gapless, so the model is told nothing.
  test.failing('DR-1987: an answer cut off by a drop is continued', async () => {
    f.live.say('assistant', 'Once upon a time');
    f.speak(0.2);
    await f.run(1000);
    const before = spoken(f).length;
    f.net.online(false);
    f.speak(0);
    await f.run(500);
    f.net.online(true);
    await f.run(5000);
    expect(f.conversation()).toEqual(talking);
    expect(spoken(f)).toHaveLength(before + 1);
    expect(spoken(f).at(-1)).toMatchObject({ audible: true });
  });

  // DR-1987: what the model is told waits until the caller can hear it (it needs DR-1986 first).
  test.failing('DR-1987: the continuation waits for the audio', async () => {
    f.live.say('assistant', 'Once upon a time');
    f.speak(0.2);
    await f.run(1000);
    const before = spoken(f).length;
    f.net.online(false);
    f.speak(0);
    await f.run(500);
    f.phone.interrupt();
    f.net.online(true);
    await f.run(3000);
    expect(spoken(f)).toHaveLength(before);
    f.phone.endInterruption();
    await f.run(10_000);
    expect(f.conversation()).toEqual(talking);
    expect(spoken(f)).toHaveLength(before + 1);
    expect(spoken(f).at(-1)).toMatchObject({ audible: true });
  });

  test('a drop in a quiet moment prompts no speech', async () => {
    const before = spoken(f).length;
    await changeNetwork(f);
    await f.run(10_000);
    expect(f.conversation()).toEqual(talking);
    expect(spoken(f)).toHaveLength(before);
  });

  const restored = (f: Fixture) => f.sounds.filter(({ name }) => name === 'restored');

  test('a refused play offers the tap at once, and the tap brings the call back', async () => {
    f.phone.refusePlayback();
    await f.run(100);
    expect(f.conversation()).toMatchObject({ resumeButton: true, hearing: false });
    f.resume();
    await f.run(1000);
    expect(f.conversation()).toEqual(talking);
  });

  test('audio that neither starts nor is refused offers the tap after ten seconds', async () => {
    f.phone.stallPlayback();
    await f.run(9500);
    expect(f.conversation()).toMatchObject({ phase: 'reconnecting', resumeButton: false });
    await f.run(600);
    expect(f.conversation()).toMatchObject({ resumeButton: true });
    f.resume();
    await f.run(1000);
    expect(f.conversation()).toEqual(talking);
  });

  test('paused playback resumes by itself, also on a hidden page', async () => {
    f.phone.visible(false);
    f.phone.pausePlayback();
    await f.run(100);
    expect(f.conversation()).toEqual(talking);
  });

  test('a second pause right after the first resumes by itself too', async () => {
    for (let pause = 0; pause < 2; pause++) {
      f.phone.pausePlayback();
      await f.run(500);
    }
    await f.run(3000);
    expect(f.conversation()).toEqual(talking);
    await f.run(10_000);
    expect(f.conversation()).toEqual(talking);
  });

  test('a hidden page asks for a new microphone only once it is visible', async () => {
    f.phone.visible(false);
    const requests = f.phone.captureRequests;
    f.phone.endCapture();
    await f.run(3000);
    expect(f.phone.captureRequests).toBe(requests);
    f.phone.visible(true);
    await f.run(1000);
    expect(f.conversation()).toEqual(talking);
  });

  test('the connection sound and the report wait for the microphone', async () => {
    const reports = f.reports();
    f.net.online(false);
    await f.run(500);
    const grant = f.phone.delayCapture();
    f.phone.endCapture();
    f.net.online(true);
    await f.run(5000);
    expect(restored(f)).toEqual([]);
    expect(f.reports()).toBe(reports);
    expect(f.conversation()).toMatchObject({
      phase: 'reconnecting',
      resumeButton: false,
      microphone: 'none',
    });
    grant();
    await f.run(1000);
    expect(f.conversation()).toEqual(talking);
    expect(restored(f)).toEqual([{ name: 'restored', audible: true }]);
    expect(f.reports()).toBe(reports + 1);
  });

  test('a muted caller stays muted through two drops and is heard after unmuting', async () => {
    f.mute(true);
    const muted = { ...talking, microphone: 'muted', sending: false } as const;
    for (let drop = 0; drop < 2; drop++) {
      await changeNetwork(f);
      expect(f.conversation()).toEqual(muted);
    }
    f.mute(false);
    await f.run(5000);
    expect(f.conversation()).toEqual(talking);
  });

  test('a hidden page reconnects and keeps talking', async () => {
    f.phone.visible(false);
    await changeNetwork(f);
    expect(f.peers).toBe(2);
    expect(f.conversation()).toEqual(talking);
  });
});
