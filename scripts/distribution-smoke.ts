import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, statSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { run } from './run';
import { japanesePdf } from '../tests/fixtures/documents';
import { version as sourceVersion } from '../package.json';

export const shippedAssets = [
  'index.html',
  'manifest.webmanifest',
  'icons/ovh-180.png',
  'icons/ovh-192.png',
  'icons/ovh-512.png',
  'client.js',
  'client.css',
  'worklet.js',
  'ASSET-LICENSES.txt',
  'vad/silero_vad_v6.3.onnx',
  'ort/ort-wasm-simd-threaded.mjs',
  'ort/ort-wasm-simd-threaded.wasm',
  'pdf/pdf.min.mjs',
  'pdf/pdf.worker.min.mjs',
  'pdf/wasm/openjpeg.wasm',
  'pdf/standard_fonts/LiberationSans-Regular.ttf',
  ...['dialing', 'ready', 'ended', 'lost', 'restored', 'standby', 'wake', 'working', 'done'].map(
    (name) => `earcons/${name}.wav`,
  ),
];

function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

/** PDF text extraction needs the embedded worker and the character maps beside it. */
async function readsDocuments(url: string, home: string, session: string): Promise<void> {
  const conversation = session.replace('ses_', 'conv_');
  const response = await fetch(`${url}v1/conversations/${conversation}/attachments`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': 'smoke-document',
      Origin: new URL(url).origin,
    },
    body: JSON.stringify({
      name: 'smoke.pdf',
      mediaType: 'application/pdf',
      data: Buffer.from(japanesePdf()).toString('base64'),
    }),
    signal: AbortSignal.timeout(25000),
  });
  assert(response.status === 200, 'Compiled upload failed');
  const { id } = (await response.json()) as { id: string };
  const text = Bun.file(join(home, 'state/attachments', session, `${id}.txt`));
  assert((await text.text()) === '[Page 1]\n日本', 'Compiled PDF text extraction failed');
}

export async function smokeExecutable(executable: string): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'ovh-compiled-'));
  const cwd = join(root, 'project');
  const home = join(root, 'config');
  mkdirSync(cwd);
  mkdirSync(home);
  await Bun.write(join(home, 'config.toml'), 'config_version=1\n[profile.live]\nadapter="fake"\n');
  // Looked today, so the smoke run asks GitHub nothing.
  await Bun.write(join(home, 'state/update-seen.toml'), `checkedAt = ${Date.now()}\n`);
  let session: string | undefined;
  try {
    const version = Bun.env.OVH_RELEASE_TAG?.slice(1) || sourceVersion;
    const cli = Bun.spawnSync([resolve(executable), '--version'], {
      cwd,
      env: { PATH: '/nonexistent', HOME: root },
    });
    assert(
      cli.exitCode === 0 && cli.stdout.toString() === `${version}\n`,
      'Compiled CLI version failed',
    );
    for (let attempt = 0; attempt < 3; attempt++) {
      const child = Bun.spawn([resolve(executable), '--home', home, '--port', '0'], {
        cwd,
        // No provider credentials, browser environment, Bun installation or external executable.
        env: { PATH: '/nonexistent', HOME: root },
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const timeout = setTimeout(() => child.kill('SIGKILL'), 15000);
      try {
        const reader = child.stdout.getReader();
        let output = '';
        while (!output.includes('\n')) {
          const part = await reader.read();
          if (part.done)
            throw new Error(`Compiled startup failed: ${await new Response(child.stderr).text()}`);
          output += new TextDecoder().decode(part.value);
        }
        reader.releaseLock();
        const url = output.trim();
        assert(/^http:\/\/127\.0\.0\.1:\d+\/$/.test(url), `Unexpected listener: ${url}`);
        const health = await fetch(url + 'healthz', { signal: AbortSignal.timeout(5000) });
        assert(
          health.status === 200 && (await health.text()) === `ok ${version}\n`,
          'Compiled health version failed',
        );
        const response = await fetch(url + 'v1/session', { signal: AbortSignal.timeout(5000) });
        assert(response.status === 200, 'Compiled session endpoint failed');
        const snapshot = (await response.json()) as { session: { id: string } };
        if (session) assert(snapshot.session.id === session, 'Compiled restart lost the session');
        session = snapshot.session.id;
        if (!attempt) await readsDocuments(url, home, session);
        const api = await fetch(url + 'v1/openapi.json');
        assert(api.status === 200 && (await api.text()).includes('/v1/session'), 'OpenAPI missing');
        for (const asset of shippedAssets) {
          const result = await fetch(url + (asset === 'index.html' ? '' : asset));
          const expected = await Bun.file(
            join(dirname(realpathSync(executable)), 'web', asset),
          ).bytes();
          const actual = new Uint8Array(await result.arrayBuffer());
          assert(result.status === 200 && actual.length > 0, `Missing shipped asset: ${asset}`);
          assert(
            createHash('sha256').update(actual).digest('hex') ===
              createHash('sha256').update(expected).digest('hex'),
            `Changed shipped asset: ${asset}`,
          );
        }
        const duplicate = Bun.spawn([resolve(executable), '--home', home, '--port', '0'], {
          cwd,
          env: { PATH: '/nonexistent', HOME: root },
          stdout: 'pipe',
          stderr: 'pipe',
        });
        assert((await duplicate.exited) === 1, 'Compiled duplicate was not rejected');
        assert(
          (await new Response(duplicate.stderr).text()).includes(url),
          'Duplicate address missing',
        );
        child.kill(attempt === 1 ? 'SIGKILL' : 'SIGTERM');
        const exit = await child.exited;
        assert(attempt === 1 ? exit !== 0 : exit === 0, 'Compiled shutdown signal failed');
        assert(
          (statSync(join(home, 'state/runtime.sqlite')).mode & 0o777) === 0o600,
          'State permissions',
        );
      } finally {
        clearTimeout(timeout);
        if (child.exitCode === null) {
          child.kill('SIGKILL');
          await child.exited;
        }
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export async function smokeArchive(archive: string): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'ovh-package-'));
  try {
    run(['tar', '-xzf', resolve(archive), '-C', root]);
    await smokeExecutable(join(root, 'ovh'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const archive = process.argv[2];
  if (!archive) throw new Error('Usage: bun scripts/distribution-smoke.ts <archive.tar.gz>');
  await smokeArchive(archive);
  console.log('Compiled distribution smoke passed (assets, session, restart, SIGTERM).');
}
