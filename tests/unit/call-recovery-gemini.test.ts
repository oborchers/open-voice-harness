/** What a lost connection means for Gemini, whose session cannot be taken over. */
import { afterEach, expect, test } from 'bun:test';
import { providers, recoveryFixture } from './call-recovery-fixture';
import type { ScriptedGemini } from './call-recovery-gemini';
import { google } from './gemini-fixture';

let done: (() => Promise<void>) | undefined;
afterEach(async () => {
  await done?.();
  done = undefined;
});

async function answering() {
  const f = recoveryFixture(providers.find(({ adapter }) => adapter === 'gemini-live'));
  done = () => f.done();
  const live = f.live as ScriptedGemini;
  live.ports.holdFor(0);
  await f.start();
  live.say('user', 'Tell me a story');
  live.fromGoogle(google.audioStart);
  live.say('assistant', 'Once upon a time');
  f.speak(0.2);
  await f.run(1000);
  return { f, live };
}
async function drop(f: Awaited<ReturnType<typeof answering>>['f']) {
  f.net.online(false);
  f.speak(0);
  await f.run(500);
  f.net.online(true);
  await f.run(10_000);
}
const requests = (live: ScriptedGemini) =>
  live.sent.filter((frame) => JSON.stringify(frame).includes('connect'));

test('the old interaction is cancelled and Google is asked once to go on', async () => {
  const { f, live } = await answering();
  await drop(f);
  expect(f.peers).toBe(2);
  expect(live.ports.sockets[0]!.url).toContain('interactions');
  const cancels = live.ports.sockets.flatMap(({ sent }) => sent);
  expect(cancels.map((frame) => frame['event_type'])).toContain('interaction.cancel');
  expect(requests(live).map((frame) => [frame['event_type'], frame['mode']])).toEqual([
    ['input', 'queue'],
  ]);
  // Nothing that still arrives of the old answer is taken over.
  const heard: string[] = [];
  live.subscribe((event) => {
    if (event.type === 'transcript') heard.push(event.text);
  });
  live.fromGoogle(google.delta('tr_2', ' there was a king'), 1);
  live.fromGoogle(google.audioStart, 1);
  await f.run(1000);
  expect(heard).toEqual([]);
  expect(requests(live)).toHaveLength(1);
});

test('an answer is continued although Google ends the session after the sound stopped', async () => {
  const { f, live } = await answering();
  f.speak(0);
  await f.run(700);
  live.hangUp();
  await f.run(10_000);
  expect(f.peers).toBe(2);
  expect(requests(live)).toHaveLength(1);
});

test('an answer that Google reported as ended is not taken up after a drop', async () => {
  const { f, live } = await answering();
  f.speak(0);
  await f.run(700);
  live.fromGoogle(google.status('idle'));
  await drop(f);
  expect(f.peers).toBe(2);
  expect(requests(live)).toEqual([]);
});
