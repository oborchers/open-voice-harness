import { expect, test } from 'bun:test';
import { browserCommand } from '../../packages/server/src/platform/browser-open';

test('browser launch uses platform argument arrays with URL as one argument', () => {
  const url = 'http://127.0.0.1:7878/';
  expect(browserCommand(url, 'darwin')).toEqual(['open', url]);
  expect(browserCommand(url, 'linux')).toEqual(['xdg-open', url]);
  expect(browserCommand(url, 'win32')).toEqual([
    'rundll32.exe',
    'url.dll,FileProtocolHandler',
    url,
  ]);
  expect(browserCommand(url).at(-1)).toBe(url);
});
