/** Explicit single paid closure probe. Start only after approval. Never run by the gate. */
import { writeFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { profileText } from '@ovh/core';
import { webRtcSession } from '@ovh/live';
import type { WebRtcProvider } from '@ovh/core/contracts';
import { gptSignaling } from './transport';
import { singleAttachment, activeUsageCost } from './webrtc-billing-observation';
import { book } from './tool-choice/ledger';
import { newSetup } from './tool-choice/new-setup';

const bundle = await Bun.build({
  entrypoints: [join(import.meta.dir, 'webrtc-billing-client.ts')],
  target: 'browser',
});
if (!bundle.success) throw new Error('Billing probe build failed');
const resultPath = join(mkdtempSync(join(tmpdir(), 'ovh-rtc-billing-')), 'result.json');
const provider = gptSignaling('OPENAI_API_KEY');
const gpt = newSetup('gpt-live');
let session: Awaited<ReturnType<WebRtcProvider['create']>> | undefined;
let attachment: ReturnType<typeof singleAttachment> | undefined;
let started = 0;
let droppedAt = 0;
let inspectedAt = 0;
let explicitCloseAt = 0;
let used = false;
let closedObserved = false;
let finalizing: Promise<object> | undefined;
const events: { at: number; type?: unknown; reason?: unknown; usage?: unknown }[] = [];
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const callbacks = {
  open() {},
  message(raw: string) {
    try {
      const event = JSON.parse(raw) as Record<string, unknown>;
      if (event['type'] === 'session.closed') closedObserved = true;
      events.push({
        at: Date.now(),
        type: event['type'],
        reason: event['reason'],
        usage: event['usage'],
      });
    } catch {
      /* Invalid events cannot confirm closure. */
    }
  },
  error() {
    events.push({ at: Date.now(), type: 'sideband.error' });
  },
  closed() {
    events.push({ at: Date.now(), type: 'sideband.closed' });
  },
};
async function finish(): Promise<object> {
  if (finalizing) return finalizing;
  finalizing = finalize();
  return finalizing;
}
async function finalize(): Promise<object> {
  if (attachment && !attachment.current) {
    inspectedAt = Date.now();
    try {
      await attachment.open();
    } catch {
      events.push({ at: Date.now(), type: 'reattach.failed' });
    }
  }
  await wait(750);
  const peerOnlyClosureObserved = closedObserved;
  if (session && !closedObserved) {
    explicitCloseAt = Date.now();
    if (attachment?.current) {
      attachment.current.send(JSON.stringify({ type: 'session.close' }));
      await wait(1500);
    }
    if (!closedObserved) {
      try {
        await session.close();
      } catch {
        events.push({ at: Date.now(), type: 'finalization.unconfirmed' });
      }
    }
  }
  attachment?.drop();
  const report = {
    creationAttempted: used,
    sessionCreated: session !== undefined,
    started,
    droppedAt,
    inspectedAt,
    explicitCloseAt,
    peerOnlyClosureObserved,
    closedObserved,
    events,
    cost: activeUsageCost(events),
  };
  writeFileSync(resultPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ resultPath, peerOnlyClosureObserved, closedObserved }));
  return report;
}
async function offer(request: Request): Promise<Response> {
  if (used) return new Response('One probe only', { status: 409 });
  used = true;
  started = Date.now();
  // A transport closure is not priced, so this cap stays booked.
  book('webrtc-billing', 'gpt-live', 0.2);
  setTimeout(() => {
    void finish();
  }, 25000);
  try {
    session = await provider.create(
      webRtcSession({
        providerGen: 1,
        instructions: profileText('Remain silent. This is a bounded transport-closure probe.'),
        history: [],
        model: gpt.model,
        options: { backendModel: String(gpt.settings['responsesModel']) },
        idle: { policy: 'active' },
      }),
      await request.text(),
    );
    attachment = singleAttachment(session, callbacks);
    await attachment.open();
    return new Response(session.answer);
  } catch {
    return new Response('Provider creation or attachment failed', { status: 502 });
  }
}
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === '/client.js') return new Response(bundle.outputs[0]);
    if (path === '/offer' && request.method === 'POST') return offer(request);
    if (path === '/drop' && request.method === 'POST') {
      droppedAt = Date.now();
      attachment?.drop();
      return new Response('Dropped');
    }
    if (path === '/finish' && request.method === 'POST') return Response.json(await finish());
    return new Response(
      '<!doctype html><meta charset="utf-8"><button>Run one paid closure probe</button>' +
        '<pre>Ready</pre><script type="module" src="/client.js"></script>',
      { headers: { 'Content-Type': 'text/html' } },
    );
  },
});
console.log(`http://127.0.0.1:${server.port}`);
const close = async () => {
  if (used) await finish();
  await server.stop(true);
  process.exit(0);
};
process.once('SIGINT', () => {
  void close();
});
process.once('SIGTERM', () => {
  void close();
});
setTimeout(() => {
  void close();
}, 180000);
