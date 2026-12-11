import { expect, test } from 'bun:test';
import type { LiveSocket } from '@ovh/core/contracts';
import { singleAttachment, activeUsageCost } from '../live/webrtc-billing-observation';

test('billing finalization joins the original pending attach and reopens only after an intentional drop', async () => {
  let attaches = 0;
  let closes = 0;
  let resolve!: (socket: LiveSocket) => void;
  const socket: LiveSocket = {
    send: () => true,
    close() {
      closes++;
    },
  };
  const connection = singleAttachment(
    {
      attach() {
        attaches++;
        return new Promise((done) => {
          resolve = done;
        });
      },
    },
    { open() {}, message() {}, error() {}, closed() {} },
  );
  const opening = connection.open();
  const finalizing = connection.open();
  expect(attaches).toBe(1);
  expect(opening).toBe(finalizing);
  resolve(socket);
  await opening;
  expect(await connection.open()).toBe(socket);
  expect(attaches).toBe(1);
  connection.drop();
  expect(closes).toBe(1);
  const inspection = connection.open();
  expect(attaches).toBe(2);
  resolve(socket);
  await inspection;
  connection.drop();
});
test('billing cost uses reported cumulative active seconds once and remains unknown without usage', () => {
  expect(activeUsageCost([])).toMatchObject({ reportedSeconds: null, estimatedLiveUsd: null });
  expect(
    activeUsageCost([
      { type: 'session.usage.updated', usage: { seconds: 15 } },
      { type: 'session.usage.updated', usage: { seconds: 20 } },
      { type: 'session.closed', usage: { seconds: 30 } },
      { type: 'session.usage.updated', usage: { seconds: 15 } },
      { type: 'other', usage: { seconds: 999 } },
      { type: 'session.closed', usage: { seconds: -1 } },
    ]),
  ).toMatchObject({ reportedSeconds: 30, estimatedLiveUsd: 0.025, activeUsdPerMinute: 0.05 });
});
