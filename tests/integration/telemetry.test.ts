import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { start } from '@ovh/server';
import { nativeTarget } from '../../scripts/distribution';
import {
  syntheticConfig,
  syntheticModel,
  typedRequest,
  until,
  spansOf,
  type ExportBody,
} from './telemetry-helper';

test('typed HTTP request exports its actual committed failed tool through the composition root', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ovh-telemetry-'));
  const bodies: ExportBody[] = [];
  const collector = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      expect(new URL(request.url).pathname).toBe('/v1/traces');
      expect(request.headers.get('authorization')).toBe('Bearer synthetic-secret-canary');
      bodies.push((await request.json()) as ExportBody);
      return Response.json({});
    },
  });
  const model = syntheticModel();
  const home = syntheticConfig(root, model.url, collector.url.origin, true);
  const runtime = start(
    { cwd: root, home, port: 0 },
    {
      secrets: {
        registry: new Map([
          [
            'env',
            {
              get: () => Promise.resolve('Bearer synthetic-secret-canary'),
              set: () => Promise.resolve(),
            },
          ],
        ]),
      },
    },
  );
  try {
    const owner = await typedRequest(runtime.url);
    const spans = await until(
      () => spansOf(bodies),
      (items) => items.some((item) => item.name === 'tool.failed'),
    );
    const call = runtime.store.calls(owner)[0]!;
    expect(call.state).toBe('failed');
    expect(spans.map((span) => span.name)).toEqual([
      'tool.requested',
      'tool.running',
      'tool.failed',
    ]);
    expect(new Set(spans.map((span) => span.traceId)).size).toBe(1);
    for (const span of spans) {
      expect(span.traceId).toMatch(/^[a-f0-9]{32}$/);
      expect(span.spanId).toMatch(/^[a-f0-9]{16}$/);
      expect(span.attributes).toContainEqual({
        key: 'ovh.operation.id',
        value: { stringValue: call.id },
      });
      expect(span.attributes).toContainEqual({
        key: 'ovh.input.mode',
        value: { stringValue: 'text' },
      });
    }
    const last = spans.at(-1)!;
    expect(BigInt(last.endTimeUnixNano) - BigInt(last.startTimeUnixNano)).toBeGreaterThanOrEqual(
      0n,
    );
    expect(JSON.stringify(bodies)).not.toContain('canary');
    expect(runtime.store.events(0).some((event) => event.type === 'call.started')).toBe(false);
    expect(model.requests()).toBe(2);
  } finally {
    runtime.close();
    await collector.stop(true);
    await model.close();
    rmSync(root, { recursive: true, force: true });
  }
});

for (const mode of ['absent', 'disabled', 'enabled', 'stalled'] as const) {
  test(`compiled extracted program: ${mode}, ambient variables and usable typed tool`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'ovh-telemetry-native-'));
    const bodies: ExportBody[] = [];
    let requests = 0;
    const released = Promise.withResolvers<Response>();
    const collector = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        requests++;
        bodies.push((await request.json()) as ExportBody);
        return mode === 'stalled' ? released.promise : Response.json({});
      },
    });
    const model = syntheticModel(mode === 'stalled' ? 100 : 1);
    const home = syntheticConfig(
      root,
      model.url,
      collector.url.origin,
      mode === 'absent' ? undefined : mode !== 'disabled',
    );
    const extract = Bun.spawnSync([
      'tar',
      '-xzf',
      resolve(`dist/distribution/ovh-${nativeTarget()}.tar.gz`),
      '-C',
      root,
    ]);
    expect(extract.exitCode).toBe(0);
    const child = Bun.spawn([join(root, 'ovh'), '--home', home, '--no-open', '--port', '0'], {
      cwd: root,
      env: {
        HOME: root,
        PATH: '/usr/bin:/bin',
        OTEL_EXPORTER_OTLP_ENDPOINT: collector.url.origin,
        OTEL_EXPORTER_OTLP_HEADERS: 'authorization=ambient-canary',
        OVH_TEST_TELEMETRY_AUTH: 'Bearer synthetic-secret-canary',
      },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const stderr = new Response(child.stderr).text();
    const reader = child.stdout.getReader();
    let output = '';
    try {
      while (!/^http:\/\/127\.0\.0\.1:\d+/m.test(output)) {
        const part = await reader.read();
        if (part.done) throw new Error(`Executable stopped: ${output} ${await stderr}`);
        output += new TextDecoder().decode(part.value);
      }
      const url = /^http:\/\/127\.0\.0\.1:\d+/m.exec(output)![0];
      await typedRequest(url);
      if (mode === 'enabled') {
        const spans = await until(
          () => spansOf(bodies),
          (items) => items.some((item) => item.name === 'tool.failed'),
        );
        expect(spans.map((span) => span.name)).toEqual([
          'tool.requested',
          'tool.running',
          'tool.failed',
        ]);
        expect(JSON.stringify(bodies)).not.toContain('canary');
      } else if (mode === 'stalled') {
        const log = await until(
          () => {
            try {
              return readFileSync(join(home, 'state/server.log'), 'utf8');
            } catch {
              return '';
            }
          },
          (value) => /OVH telemetry losses/.test(value),
        );
        const entry = JSON.parse(log.trim().split('\n').at(-1)!) as { message: string };
        const counters = JSON.parse(
          /OVH telemetry losses (\{[^\n]+?\})/.exec(entry.message)![1]!,
        ) as { dropped: number };
        expect(counters.dropped).toBeGreaterThan(0);
        expect(requests).toBe(1);
        expect((await fetch(new URL('/v1/session', url))).status).toBe(200);
      } else {
        expect(requests).toBe(0);
        expect(bodies).toHaveLength(0);
      }
    } finally {
      child.kill('SIGTERM');
      await child.exited;
      released.resolve(Response.json({}));
      await reader.cancel();
      expect(await stderr).not.toContain('synthetic-secret-canary');
      await collector.stop(true);
      await model.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, 15000);
}
