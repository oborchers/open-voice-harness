import { expect, test } from 'bun:test';
import { EchoStart } from '../../apps/web/audio/echo-start';

test('the microphone is silent only while the first six seconds of the voice play', () => {
  const echo = new EchoStart(100);
  const input = new Float32Array(100).fill(0.5);
  const silent = new Float32Array(100);
  // Without a start, as on every other device, nothing is hidden.
  expect(echo.microphone(input, true)).toBe(input);
  echo.start();
  for (let second = 0; second < 6; second++) {
    expect(echo.microphone(input, false)).toBe(input);
    expect(echo.microphone(input, true)).toEqual(silent);
  }
  expect(echo.microphone(input, true)).toBe(input);
});
