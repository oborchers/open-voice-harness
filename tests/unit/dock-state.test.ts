import { expect, test } from 'bun:test';
import { dockState } from '../../apps/web/ui/dock-state';
import type { DockInput, DockReading } from '../../apps/web/ui/dock-state';
import type { DisplayedCall } from '../../apps/web/ui/active-call';
import { conversationId } from './web-fakes';

const here = conversationId(1);
const other = conversationId(2);
const reported = (patch: Partial<DisplayedCall> = {}): DisplayedCall => ({
  id: 'call',
  conversationId: here,
  title: 'Notes',
  state: 'ready',
  durationSeconds: 5,
  ...patch,
});
const input = (
  patch: Partial<DockInput> = {},
  state: Partial<DockInput['state']> = {},
): DockInput => ({
  calling: true,
  live: here,
  viewed: here,
  muted: false,
  soundOff: false,
  state: { phase: 'active', status: 'listening', ...state },
  ...patch,
});
const reading = (patch: Partial<DockReading> = {}): DockReading => ({
  call: null,
  stale: false,
  ending: false,
  ...patch,
});

test('without a call there is no dock', () => {
  expect(dockState(input({ calling: false }, { phase: 'idle' }), reading())).toBeNull();
});

test('a live call here offers the keys and names what is heard', () => {
  const dock = dockState(input(), reading({ call: reported() }))!;
  expect(dock).toMatchObject({
    local: true,
    phase: 'live',
    elsewhere: false,
    audio: 'ok',
    speaking: false,
    canEnd: true,
    warn: false,
    label: 'Listening',
  });
});

test('speaking and a muted microphone are both said, and Stop shows only while speaking', () => {
  // The key shows the muted microphone, so it warns of nothing and draws no line of its own.
  const speaking = dockState(
    input({ muted: true }, { playing: true }),
    reading({ call: reported() }),
  )!;
  expect(speaking).toMatchObject({
    speaking: true,
    label: 'Assistant speaking',
    note: 'Microphone muted',
    warn: false,
  });
  expect(dockState(input({ muted: true }), reading({ call: reported() }))).toMatchObject({
    speaking: false,
    label: 'Microphone muted',
    warn: false,
    quiet: true,
  });
});

test('paused audio is a state of the sound key and leaves the microphone alone', () => {
  const paused = dockState(input({ muted: true }, { audioInterrupted: true }), reading())!;
  expect(paused).toMatchObject({
    audio: 'paused',
    muted: true,
    label: 'Audio paused. Tap to resume your call.',
  });
  const failed = dockState(
    input({}, { audioInterrupted: true, status: 'audio_resume_failed' }),
    reading(),
  )!;
  expect(failed.audio).toBe('failed');
  expect(failed.label).toContain('Audio could not resume');
});

test('a call that is still connecting or restoring offers only the way out', () => {
  const connecting = dockState(input({ live: undefined }, { phase: 'starting' }), reading())!;
  expect(connecting).toMatchObject({ phase: 'connecting', elsewhere: false, canEnd: true });
  const restoring = dockState(input({}, { phase: 'reconnecting' }), reading({ call: reported() }))!;
  expect(restoring).toMatchObject({ phase: 'limited', label: 'Restoring connection', warn: true });
  const standby = dockState(input({}, { phase: 'standby' }), reading({ call: reported() }))!;
  expect(standby.phase).toBe('limited');
});

test('a call in another conversation stays reachable from every view', () => {
  expect(dockState(input({ viewed: other }), reading({ call: reported() }))!.elsewhere).toBe(true);
  // The start page reads no conversation.
  expect(dockState(input({ viewed: undefined }), reading())!.elsewhere).toBe(true);
});

test('a call on another device can be ended, but not while its status is unknown', () => {
  const remote = reported({ device: 'iPhone', state: 'disconnected' });
  const idle = input({ calling: false }, { phase: 'idle' });
  const known = dockState(idle, reading({ call: remote }))!;
  expect(known).toMatchObject({
    local: false,
    phase: 'remote',
    label: 'Call connection lost',
    warn: true,
    canEnd: true,
  });
  const stale = dockState(idle, reading({ call: remote, stale: true }))!;
  expect(stale).toMatchObject({ label: 'Call status unavailable', canEnd: false, warn: true });
  const ending = dockState(idle, reading({ call: remote, ending: true }))!;
  expect(ending).toMatchObject({ label: 'Ending call', canEnd: false });
});

test('a call here stays endable while its status is unknown', () => {
  expect(dockState(input(), reading({ call: reported(), stale: true }))!.canEnd).toBe(true);
});

test('the sound being off is its own fact, said next to the microphone and never mixed with it', () => {
  const quiet = dockState(input({ soundOff: true }), reading({ call: reported() }))!;
  expect(quiet).toMatchObject({ soundOff: true, muted: false, label: 'Sound off', quiet: true });
  const both = dockState(input({ soundOff: true, muted: true }), reading({ call: reported() }))!;
  expect(both).toMatchObject({ label: 'Microphone muted, Sound off', quiet: true });
  const speaking = dockState(
    input({ soundOff: true }, { playing: true }),
    reading({ call: reported() }),
  )!;
  expect(speaking).toMatchObject({ label: 'Assistant speaking', note: 'Sound off', quiet: false });
  expect(dockState(input(), reading({ call: reported() }))).toMatchObject({ soundOff: false });
});

test('paused audio keeps the sound state and warns before the sound note', () => {
  const dock = dockState(input({ soundOff: true }, { audioInterrupted: true }), reading())!;
  expect(dock).toMatchObject({
    audio: 'paused',
    soundOff: true,
    label: 'Audio paused. Tap to resume your call.',
  });
});

test('the sound note is still said while the connection restores or the call connects', () => {
  expect(
    dockState(input({ soundOff: true }, { phase: 'reconnecting' }), reading({ call: reported() })),
  ).toMatchObject({ note: 'Sound off', warn: true });
  expect(
    dockState(input({ soundOff: true }, { phase: 'starting' }), reading({ call: reported() })),
  ).toMatchObject({ note: 'Sound off' });
  expect(dockState(input({ soundOff: true }, { audioInterrupted: true }), reading())).toMatchObject(
    { audio: 'paused', note: 'Sound off' },
  );
});
