import { expect, test } from 'bun:test';
import { browserDiagnostics } from '../../packages/server/src/ingress/browser-diagnostics';
import { harness } from './helpers';

test('diagnostic ingress rejects oversized, malformed and revoked requests without session writes', async () => {
  const { store } = harness();
  const session = store.resume('/diagnostics');
  const cursor = store.watermark();
  const identity = {
    kind: 'operator',
    sender: 'owner',
    valid: () => false,
    watch: () => () => {},
  } as const;
  const request = (body: string) =>
    new Request('http://localhost/v1/browser-diagnostics', { method: 'POST', body });
  try {
    expect(
      (await browserDiagnostics(request('x'.repeat(24_001)), store, session.folder, identity))
        .status,
    ).toBe(413);
    expect(browserDiagnostics(request('{'), store, session.folder, identity)).rejects.toThrow(
      'Invalid JSON body',
    );
    const batch = {
      id: '00000000-0000-4000-8000-000000000001',
      sessionId: session.id,
      clientGen: 1,
      events: [{ kind: 'offline', at: '2026-12-19T10:00:00Z' }],
    };
    expect(
      (await browserDiagnostics(request(JSON.stringify(batch)), store, session.folder, identity))
        .status,
    ).toBe(401);
    expect(store.events(cursor)).toEqual([]);
  } finally {
    store.close();
  }
});
