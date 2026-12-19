import { expect, spyOn, test } from 'bun:test';
import type { AudioWelcome } from '@ovh/core/contracts';
import { BrowserDiagnostics } from '../../apps/web/platform/browser-diagnostics';

// Exercise the real transport adapter with fake browser primitives, without network access.
test('browser diagnostics use JSON beacons and fall back to authenticated keepalive fetch', async () => {
  const saved = new Map(
    ['navigator', 'sessionStorage'].map((key) => [
      key,
      Object.getOwnPropertyDescriptor(globalThis, key),
    ]),
  );
  const values = new Map<string, string>();
  let accepted = true;
  let storageFails = false;
  const beacons: Blob[] = [];
  const requests: RequestInit[] = [];
  const simulatedFetch = Object.assign(
    (_input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(init!);
      return Promise.resolve(new Response('{}'));
    },
    { preconnect() {} },
  );
  const fetch = spyOn(globalThis, 'fetch').mockImplementation(simulatedFetch);
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      onLine: true,
      sendBeacon(_path: string, data: Blob) {
        beacons.push(data);
        return accepted;
      },
    },
  });
  Object.defineProperty(globalThis, 'sessionStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem(key: string, value: string) {
        if (storageFails) throw new Error('Storage unavailable');
        values.set(key, value);
      },
    },
  });
  try {
    const diagnostics = new BrowserDiagnostics();
    diagnostics.begin();
    diagnostics.bind({
      diagnosticSessionId: `ses_${'1'.repeat(26)}`,
      clientGen: 1,
    } as AudioWelcome);
    diagnostics.record({ kind: 'pagehide', persisted: false });
    await diagnostics.flush(true);
    expect(beacons[0]!.type.split(';')[0]).toBe('application/json');
    expect(JSON.parse(await beacons[0]!.text())).toMatchObject({ events: [{ kind: 'pagehide' }] });
    accepted = false;
    await diagnostics.flush(true);
    await diagnostics.flush();
    expect(requests).toHaveLength(2);
    expect(
      requests.every((request) => request.keepalive && request.credentials === 'same-origin'),
    ).toBe(true);
    expect(requests[0]!.body).toBe(requests[1]!.body);
    expect(JSON.parse(values.get('ovh.browserDiagnostics')!)).toEqual([]);
    storageFails = true;
    diagnostics.record({ kind: 'online' });
    await diagnostics.flush();
    diagnostics.end();
  } finally {
    fetch.mockRestore();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
