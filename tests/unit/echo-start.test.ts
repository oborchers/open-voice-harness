import { expect, test } from 'bun:test';
import { EchoStart } from '../../apps/web/audio/echo-start';

const input = new Float32Array(100).fill(0.5);
const silent = new Float32Array(100);
const voice = new Float32Array(100).fill(0.2);

test('the microphone is silent only while the first six seconds of the voice are audible', () => {
  const echo = new EchoStart(1000);
  // Without a start, as on every other device, nothing is hidden.
  echo.played(voice);
  expect(echo.microphone(input)).toBe(input);
  echo.start();
  for (let block = 0; block < 60; block++) {
    echo.played(voice);
    expect(echo.microphone(input)).toEqual(silent);
  }
  // The echo of the last words still arrives, then the microphone stays open.
  for (let block = 0; block < 2; block++) expect(echo.microphone(input)).toEqual(silent);
  for (let block = 0; block < 20; block++) {
    echo.played(voice);
    expect(echo.microphone(input)).toBe(input);
  }
});

test('silence neither hides the caller nor uses up the window', () => {
  const echo = new EchoStart(1000);
  echo.start();
  for (let block = 0; block < 100; block++) {
    echo.played(block % 2 ? silent : undefined);
    expect(echo.microphone(input)).toBe(input);
  }
  echo.played(voice);
  expect(echo.microphone(input)).toEqual(silent);
});
