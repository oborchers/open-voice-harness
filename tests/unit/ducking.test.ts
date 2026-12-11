import { expect, test } from 'bun:test';
import { Ducking } from '../../apps/web/audio/ducking';
import { SpeechSuspicion } from '../../apps/web/audio/speech-suspicion';

test('suspicion lowers playback, holds and returns in steps without a stop', () => {
  const duck = new Ducking();
  duck.speech(true, 0);
  expect(duck.gain(20)).toBeCloseTo(0.625);
  expect(duck.gain(40)).toBeCloseTo(0.25);
  duck.speech(false, 100);
  expect(duck.gain(749)).toBeCloseTo(0.25);
  expect(duck.gain(750)).toBeCloseTo(0.25);
  expect(duck.gain(800)).toBeCloseTo(0.2875);
  expect(duck.gain(1750)).toBe(1);
});
test('tail, renewed speech and configured durations govern recovery', () => {
  const duck = new Ducking({
    level: 0.4,
    minMs: 100,
    tailMs: 300,
    releaseMs: 200,
    releaseSteps: 4,
  });
  duck.speech(true, 0);
  duck.speech(false, 500);
  expect(duck.gain(800)).toBeCloseTo(0.4);
  expect(duck.gain(900)).toBeCloseTo(0.7);
  duck.speech(true, 900);
  expect(duck.gain(920)).toBeCloseTo(0.55);
  expect(duck.gain(1200)).toBeCloseTo(0.4);
  duck.speech(false, 1200);
  expect(duck.gain(1700)).toBe(1);
});
test('weak measured echo cancellation deepens RTC ducking, missing ERLE keeps fixed depth', () => {
  const duck = new Ducking();
  duck.erle(0);
  duck.speech(true, 0);
  expect(duck.gain(40)).toBeCloseTo(0.25 * 10 ** (-8 / 20));
  duck.erle(7);
  expect(duck.gain(100)).toBeCloseTo(0.25 * 10 ** (-8 / 20));
  duck.speech(false, 100);
  duck.speech(true, 100);
  expect(duck.gain(120)).toBeCloseTo((0.25 * 10 ** (-8 / 20) + 0.25 * 10 ** (-1 / 20)) / 2);
  expect(duck.gain(140)).toBeCloseTo(0.25 * 10 ** (-1 / 20));
  duck.erle(20);
  expect(duck.gain(200)).toBeCloseTo(0.25 * 10 ** (-1 / 20));
  duck.speech(false, 200);
  duck.speech(true, 200);
  expect(duck.gain(240)).toBeCloseTo(0.25);
  duck.reset();
  expect(duck.gain(201)).toBe(1);
  duck.speech(true, 300);
  expect(duck.gain(400)).toBeCloseTo(0.25);
});
test('independent suspicion reacts below barge-in threshold and releases after three quiet frames', () => {
  const events: boolean[] = [];
  const detector = new SpeechSuspicion((value) => events.push(value));
  detector.observe(0.9);
  detector.observe(0.4);
  expect(events).toEqual([]);
  detector.observe(0.55);
  detector.observe(0.55);
  expect(events).toEqual([true]);
  detector.observe(0.1);
  detector.observe(0.1);
  expect(events).toEqual([true]);
  detector.observe(0.3);
  detector.observe(0.1);
  detector.observe(0.1);
  detector.observe(0.1);
  expect(events).toEqual([true, false]);
});

test('disabled ducking keeps gain unchanged', () => {
  const duck = new Ducking({ enabled: false });
  duck.speech(false, 0);
  duck.speech(true, 0);
  duck.speech(true, 100);
  expect(duck.gain(200)).toBe(1);
  duck.speech(false, 200);
  expect(duck.gain(400)).toBe(1);
});

test('device policy removes a running hold and allows fresh suspicion on reenable', () => {
  const duck = new Ducking();
  duck.speech(true, 0);
  expect(duck.gain(40)).toBe(0.25);
  duck.allow(false);
  expect(duck.gain(50)).toBe(1);
  duck.speech(true, 60);
  expect(duck.gain(100)).toBe(1);
  duck.allow(false);
  duck.allow(true);
  duck.speech(true, 200);
  expect(duck.gain(240)).toBe(0.25);
});
