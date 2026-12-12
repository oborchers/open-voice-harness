import { expect, test } from 'bun:test';
import { parseEvent } from '@ovh/core';
import { capture, parseReplay } from '../replay/format';
import input from '../fixtures/replay/capture-input.json';

test('capture preserves timing and observations while excluding private text, paths and nested input', () => {
  const first = parseEvent(input);
  const second = parseEvent({
    ...input,
    seq: 2,
    time: '2026-12-11T12:00:00.125Z',
    type: 'playback.activity',
  });
  const r = capture([first, second], 'interruption', 1, 2);
  expect(r.events.map((e) => e.at)).toEqual([0, 125]);
  expect(r.events[0]!.data).toEqual({
    probability: 0.75,
    speaking: true,
    role: 'user',
    text: '[redacted]',
  });
  for (const text of ['Confidential', 'private', '/projects/', 'Private Person'])
    expect(JSON.stringify(r)).not.toContain(text);
  expect(parseReplay(JSON.parse(JSON.stringify(r)))).toEqual(r);
});
test('recordings reject reintroduced text, unknown metadata and invalid sequence/time order', () => {
  const r = capture([parseEvent(input)], 'interruption', 1, 1);
  expect(() => parseReplay({ ...r, source: { ...r.source, path: 'private' } })).toThrow();
  expect(() =>
    parseReplay({ ...r, events: [{ ...r.events[0], data: { text: input.data.text } }] }),
  ).toThrow();
  expect(() => parseReplay({ ...r, events: [r.events[0], r.events[0]] })).toThrow();
  expect(() => parseReplay({ ...r, events: [{ ...r.events[0], at: -1 }] })).toThrow();
  expect(() => capture([parseEvent(input)], 'restart', 2, 1)).toThrow();
});
