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

  test('an answer cut off by a drop is continued', async () => {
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

  test('the continuation waits for the audio', async () => {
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

  /** The model is in the middle of an answer. */
  async function answering(): Promise<void> {
    f.live.say('user', 'Tell me a story');
    f.live.say('assistant', 'Once upon a time');
    f.speak(0.2);
    await f.run(1000);
  }
  /** The requests to go on that reached the model since the call started. */
  const asked = () => spoken(f).filter(({ text }) => text.includes('connect'));

  test('an open question is answered after a drop', async () => {
    f.live.say('user', 'What time is it?');
    await changeNetwork(f);
    expect(asked()).toHaveLength(1);
    expect(asked()[0]).toMatchObject({ audible: true });
    expect(asked()[0]!.text).toContain('still unanswered');
  });

  /** The media connection dies, and the page gives up on it after ten seconds. */
  async function loseMediaOnly(): Promise<void> {
    f.loseMedia();
    await f.run(3000);
    f.peer.change('disconnected');
    await f.run(10_500);
    f.restoreMedia();
    await f.run(2000);
    expect(f.peers).toBe(2);
  }

  test('a lost media connection alone is continued, although the voice went quiet first', async () => {
    await answering();
    await loseMediaOnly();
    expect(asked()).toHaveLength(1);
  });

  test('a media connection that dies in a quiet moment prompts no speech', async () => {
    await answering();
    f.speak(0);
    await f.run(5000);
    await loseMediaOnly();
    expect(asked()).toEqual([]);
  });

  test('a request still queued at the provider is withdrawn by what comes after', async () => {
    for (const after of [() => f.live.say('user', 'Stop that'), () => f.stop()]) {
      await answering();
      f.net.online(false);
      f.speak(0);
      await f.run(500);
      f.net.online(true);
      await f.run(5000);
      const request = asked().at(-1)!;
      expect(request.admit?.()).toBe(true);
      after();
      await f.run(500);
      expect(request.admit?.()).toBe(false);
    }
  });

  test('Stop while the sound is still missing drops the continuation', async () => {
    await answering();
    f.net.online(false);
    f.speak(0);
    await f.run(500);
    f.phone.interrupt();
    f.net.online(true);
    await f.run(3000);
    f.stop();
    f.phone.endInterruption();
    await f.run(10_000);
    expect(asked()).toEqual([]);
  });

  test('a provider that lost the media connection is continued too', async () => {
    await answering();
    f.live.hangUp();
    await f.run(10_000);
    expect(f.peers).toBe(2);
    expect(asked()).toHaveLength(1);
  });

  test('a second drop during the reconnect gives one continuation', async () => {
    await answering();
    f.net.state.lose = ['rtc.offer_requested'];
    f.net.online(false);
    f.speak(0);
    await f.run(500);
    f.net.online(true);
    await f.run(15_000);
    expect(f.net.state).toMatchObject({ lose: [], connections: 3 });
    expect(f.conversation()).toEqual(talking);
    expect(asked()).toHaveLength(1);
  });

  test('a continuation waits for the tap that brings the sound back', async () => {
    await answering();
    f.net.online(false);
    f.speak(0);
    await f.run(500);
    f.phone.refusePlayback();
    f.net.online(true);
    await f.run(15_000);
    expect(f.conversation()).toMatchObject({ resumeButton: true, hearing: false });
    expect(asked()).toEqual([]);
    f.resume();
    await f.run(1000);
    expect(asked()).toHaveLength(1);
    expect(asked()[0]).toMatchObject({ audible: true });
  });

  test.each([
    ['says something new', (f: Fixture) => f.live.say('user', 'Never mind')],
    ['types something', (f: Fixture) => f.type()],
    ['hears the model go on by itself', (f: Fixture) => f.live.say('assistant', 'As I said')],
  ])('nothing is continued once the caller %s', async (_what, happens) => {
    await answering();
    f.net.online(false);
    f.speak(0);
    await f.run(500);
    f.phone.interrupt();
    f.net.online(true);
    await f.run(3000);
    happens(f);
    f.phone.endInterruption();
    await f.run(10_000);
    expect(f.conversation()).toEqual(talking);
    expect(asked()).toEqual([]);
  });

  test('a stopped answer is not taken up again', async () => {
    await answering();
    f.stop();
    f.speak(0);
    await f.run(2000);
    await changeNetwork(f);
    await f.run(5000);
    expect(asked()).toEqual([]);
  });

  test('a finished answer is a quiet moment again', async () => {
    await answering();
    f.speak(0);
    await f.run(3000);
    await changeNetwork(f);
    await f.run(5000);
    expect(asked()).toEqual([]);
  });

  test('a muted caller still hears the continuation', async () => {
    f.mute(true);
    await answering();
    await changeNetwork(f);
    expect(f.conversation()).toMatchObject({ microphone: 'muted', hearing: true });
    expect(asked()).toHaveLength(1);
  });

  test('a running tool is named to the new model, which is told not to start it again', async () => {
    f.runTool('send_the_letter');
    const before = f.live.injected.length;
    await changeNetwork(f);
    const told = f.live.injected.slice(before);
    expect(told.some(({ text }) => text.includes('send_the_letter'))).toBe(true);
    expect(asked()).toHaveLength(1);
    expect(asked()[0]!.text).toContain('Do not start a tool call again');
  });

  test('a waiting notice is spoken after the continuation, not with it', async () => {
    await answering();
    f.net.online(false);
    f.speak(0);
    await f.run(500);
    f.notify();
    const before = spoken(f).length;
    f.net.online(true);
    await f.run(2000);
    expect(spoken(f).slice(before)).toHaveLength(1);
    expect(asked()).toHaveLength(1);
    await f.run(10_000);
    expect(spoken(f).slice(before)).toHaveLength(2);
    expect(spoken(f).at(-1)).not.toBe(asked()[0]);
  });

  test('after a long break the model first says what it was about', async () => {
    await answering();
    f.net.online(false);
    f.speak(0);
    await f.run(90_000);
    f.net.online(true);
    await f.run(15_000);
    expect(asked()).toHaveLength(1);
    expect(asked()[0]!.text).toStartWith('The connection was gone for a while');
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
