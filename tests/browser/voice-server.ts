/** Free browser probe: real client socket and ONNX, synthetic provider, no API credentials. */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start } from '@ovh/server';
import type { LiveSocketFactory } from '@ovh/core/contracts';

const root = mkdtempSync(join(tmpdir(), 'ovh-browser-'));
const home = join(root, 'global');
mkdirSync(home);
writeFileSync(
  join(home, 'config.toml'),
  'config_version=1\n[profile]\nprompt="Synthetic browser probe"\n[profile.live]\nadapter="gpt-live"\n[profile.live.adapters.gpt-live]\nmodel = "gpt-live-1.1"\nvoice = "nuri"\nresponsesModel = "fake"\nmaxSessionSeconds = 300\n[profile.dispatcher]\nadapter = "openai"\nmodel = "fake"\napi_key = "env:OPENAI_API_KEY"\n',
);
const sockets: LiveSocketFactory = {
  open(events) {
    let interval: ReturnType<typeof setInterval> | undefined;
    let position = 0;
    let lastSpeech = 0;
    let needsQuiet = false;
    let quietUntil = 0;
    queueMicrotask(() => events.open());
    return {
      send(raw) {
        const event = JSON.parse(raw) as { type: string; audio?: string };
        if (event.type === 'session.start') {
          events.message(
            JSON.stringify({ type: 'session.started', session: { expires_at: 9999999999 } }),
          );
          interval = setInterval(() => {
            const now = Date.now();
            if (needsQuiet && now - lastSpeech >= 700) {
              needsQuiet = false;
              quietUntil = now + 200;
            }
            const samples = Int16Array.from({ length: 2400 }, (_, i) =>
              now < quietUntil ? 0 : Math.sin(((position + i) * 2 * Math.PI * 220) / 24000) * 8000,
            );
            position += samples.length;
            events.message(
              JSON.stringify({
                type: 'session.output_audio.delta',
                delta: Buffer.from(samples.buffer).toString('base64'),
              }),
            );
          }, 100);
        }
        if (event.type === 'session.input_audio.append' && event.audio) {
          const bytes = Buffer.from(event.audio, 'base64');
          let peak = 0;
          for (let i = 0; i < bytes.length; i += 2)
            peak = Math.max(peak, Math.abs(bytes.readInt16LE(i)));
          if (peak > 1000) {
            lastSpeech = Date.now();
            needsQuiet = true;
          }
        }
        if (event.type === 'session.close')
          events.message(
            JSON.stringify({
              type: 'session.closed',
              usage: { seconds: 0 },
              reason: 'close_requested',
            }),
          );
        return true;
      },
      close() {
        clearInterval(interval);
        events.closed();
      },
    };
  },
};
const runtime = start({ cwd: root, home, port: 0 }, { liveSockets: sockets });
const fixture = process.argv[2];
const media = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(request) {
    if (new URL(request.url).pathname === '/speech.wav' && fixture)
      return new Response(Bun.file(fixture), { headers: { 'Access-Control-Allow-Origin': '*' } });
    return new Response('No fixture', { status: 404 });
  },
});
console.log(
  JSON.stringify({ url: runtime.url, speech: `http://127.0.0.1:${media.port}/speech.wav` }),
);
const close = () => {
  runtime.close();
  void media.stop(true);
  rmSync(root, { recursive: true, force: true });
  process.exit(0);
};
process.once('SIGINT', close);
process.once('SIGTERM', close);
