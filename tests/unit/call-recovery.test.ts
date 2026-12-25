/**
 * Lost connections on an iPhone, end to end: the browser client, the phone's audio rules from
 * WebKit, the server relay and a simulated clock. A case that is still broken is an expected
 * failure that names its ticket. It turns red once the ticket fixes it; make it a plain test then.
 */
import { describe, expect, test } from 'bun:test';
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
  async function call(): Promise<Fixture> {
    const f = recoveryFixture(provider.live());
    await f.start();
    expect(f.conversation()).toEqual(talking);
    return f;
  }
  const spoken = (f: Fixture) => f.live.injected.filter(({ mode }) => mode === 'spoken');

  test('the socket goes first: the call continues without a tap', async () => {
    const f = await call();
    await changeNetwork(f);
    expect(f.peers).toBe(2);
    expect(f.conversation()).toEqual(talking);
    expect(f.sounds.at(-1)).toEqual({ name: 'restored', audible: true });
    await f.done();
  });

  test('the media connection goes first: the call continues without a tap', async () => {
    const f = await call();
    f.peer.change('disconnected');
    // The page gives a silent media connection ten seconds before it reconnects.
    await f.run(12_000);
    expect(f.peers).toBe(2);
    expect(f.conversation()).toEqual(talking);
    expect(f.sounds.at(-1)).toEqual({ name: 'restored', audible: true });
    await f.done();
  });

  test.each([
    ['before the new media offer', 'rtc.offer_requested'],
    ['before the new media answer', 'webrtc_answer'],
  ])('a second drop %s still ends in a running call', async (_moment, message) => {
    const f = await call();
    f.net.state.lose = [message];
    await changeNetwork(f);
    await f.run(10_000);
    expect(f.net.state).toMatchObject({ lose: [], connections: 3 });
    expect(f.conversation()).toEqual(talking);
    await f.done();
  });

  // DR-1985: every welcome replaces the resume token, so the browser's token is stale after one
  // lost welcome and the call never comes back.
  test.failing('DR-1985: a welcome that is lost twice does not end the call', async () => {
    const f = await call();
    f.net.state.lose = ['"type":"welcome"', '"type":"welcome"'];
    await changeNetwork(f);
    await f.run(20_000);
    expect(f.net.state.lose).toEqual([]);
    expect(f.conversation()).toEqual(talking);
    await f.done();
  });

  // DR-1985: the check after a return to the page ignores that the socket has just connected.
  test.failing('DR-1985: a connection that just returned is not replaced', async () => {
    const f = await call();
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
    await f.done();
  });

  // DR-1986: a play() that the phone refused is not repeated once the audio is free again.
  test.failing('DR-1986: audio that the phone frees late resumes without a tap', async () => {
    const f = await call();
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
    await f.done();
  });

  // DR-1987: a resumed WebRTC call counts as gapless, so the model is told nothing.
  test.failing('DR-1987: an answer cut off by a drop is continued', async () => {
    const f = await call();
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
    await f.done();
  });

  test('a drop in a quiet moment prompts no speech', async () => {
    const f = await call();
    const before = spoken(f).length;
    await changeNetwork(f);
    await f.run(10_000);
    expect(f.conversation()).toEqual(talking);
    expect(spoken(f)).toHaveLength(before);
    await f.done();
  });

  test('a muted caller stays muted through two drops and is heard after unmuting', async () => {
    const f = await call();
    f.mute(true);
    const muted = { ...talking, microphone: 'muted', sending: false } as const;
    for (let drop = 0; drop < 2; drop++) {
      await changeNetwork(f);
      expect(f.conversation()).toEqual(muted);
    }
    f.mute(false);
    await f.run(5000);
    expect(f.conversation()).toEqual(talking);
    await f.done();
  });

  test('a hidden page reconnects and keeps talking', async () => {
    const f = await call();
    f.phone.visible(false);
    await changeNetwork(f);
    expect(f.peers).toBe(2);
    expect(f.conversation()).toEqual(talking);
    await f.done();
  });
});
