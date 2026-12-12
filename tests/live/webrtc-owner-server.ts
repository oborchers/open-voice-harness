/** Explicit owner listening comparison. No provider opens until the browser's Start gesture. */
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start } from '@ovh/server';

const root = mkdtempSync(join(tmpdir(), 'ovh-rtc-owner-'));
writeFileSync(join(root, 'vergleich.txt'), 'Kieselstein 731\n');
const base = await Bun.file(join(import.meta.dir, '../../examples/german/profile.toml')).text();
const probes = ['websocket', 'webrtc'].map((transport) => {
  const home = join(root, transport);
  mkdirSync(home);
  const profile = base
    .replace(
      '[profile.live.adapters.gpt-live]',
      '[profile.live.adapters.gpt-live]\nmaxSessionSeconds = 90',
    )
    .replace('transport = "webrtc"', `transport = "${transport}"`)
    .replace('closeAfterSeconds = 15', 'standbyAfterSeconds = 5\ncloseAfterSeconds = 60')
    .replace('[profile.recovery]', '[profile.recovery]\nmaxRenewals = 0');
  writeFileSync(join(home, 'config.toml'), profile);
  const runtime = start({ cwd: root, home, port: 0 });
  const log = join(root, `${transport}.jsonl`);
  let cursor = 0;
  const capture = () => {
    const events = runtime.store.events(cursor);
    for (const event of events) {
      cursor = Math.max(cursor, event.seq);
      appendFileSync(log, JSON.stringify(event) + '\n');
    }
  };
  console.log(JSON.stringify({ transport, url: runtime.url, root, log, maxSessionSeconds: 90 }));
  return { runtime, capture };
});
const capture = setInterval(() => probes.forEach((probe) => probe.capture()), 250);
const close = () => {
  clearInterval(capture);
  probes.forEach((probe) => {
    probe.capture();
    probe.runtime.close();
  });
  process.exit(0);
};
process.once('SIGINT', close);
process.once('SIGTERM', close);
setTimeout(close, 20 * 60 * 1000);
