import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, existsSync, mkdirSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { nativeTarget } from '../../scripts/distribution';
import { smokeArchive, smokeExecutable } from '../../scripts/distribution-smoke';

const asset = `ovh-${nativeTarget()}.tar.gz`;
const archive = resolve(`dist/distribution/${asset}`);
const installer = resolve('install/ovh-installer.sh');

test('compiled archive runs outside the checkout with all assets, durable restart and no Bun on PATH', async () => {
  expect(await Bun.file(archive).exists()).toBe(true);
  await smokeArchive(archive);
}, 45000);

test('release installer verifies downloads before install, preserves an existing install on mismatch and serves sidecars through its symlink', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ovh-install-'));
  const prefix = join(root, 'prefix with spaces');
  const bytes = await Bun.file(archive).bytes();
  const digest = createHash('sha256').update(bytes).digest('hex');
  let corrupt = false;
  const requests: string[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname;
      requests.push(path);
      if (path === `/releases/download/v0.1.0/${asset}`) return new Response(bytes);
      if (path === `/releases/download/v0.1.0/${asset}.sha256`)
        return new Response(`${corrupt ? '0'.repeat(64) : digest}  ${asset}\n`);
      return new Response('Not found', { status: 404 });
    },
  });
  const install = async (destination = prefix, overrides: Record<string, string> = {}) => {
    const child = Bun.spawn(['sh', installer, '--version', 'v0.1.0', '--prefix', destination], {
      env: { ...process.env, ...overrides, OVH_RELEASE_ROOT: `${server.url}releases` },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [exit, output, error] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    return { exit, output, error };
  };
  try {
    const success = await install();
    expect(success).toMatchObject({ exit: 0, error: '' });
    expect(success.output).toContain(`Installed ovh at ${prefix}/bin/ovh`);
    expect(requests).toEqual([
      `/releases/download/v0.1.0/${asset}`,
      `/releases/download/v0.1.0/${asset}.sha256`,
    ]);
    expect(existsSync(join(prefix, 'lib/ovh', digest, 'web/ort/ort-wasm-simd-threaded.wasm'))).toBe(
      true,
    );
    await smokeExecutable(join(prefix, 'bin/ovh'));
    const failedPrefix = join(root, 'interrupted install');
    const tools = join(root, 'move-tools');
    mkdirSync(tools);
    await Bun.write(join(tools, 'mv'), Bun.file('tests/fixtures/distribution-failed-move.sh'));
    chmodSync(join(tools, 'mv'), 0o755);
    const interrupted = await install(failedPrefix, { PATH: `${tools}:${process.env.PATH ?? ''}` });
    expect(interrupted.exit).toBe(23);
    expect(interrupted.error).toContain('simulated failed transfer');
    expect(existsSync(join(failedPrefix, 'lib/ovh', digest))).toBe(false);
    expect(existsSync(join(failedPrefix, 'bin/ovh'))).toBe(false);
    const before = await Bun.file(join(prefix, 'bin/ovh')).bytes();
    corrupt = true;
    const failure = await install();
    expect(failure.exit).not.toBe(0);
    expect(failure.error).toContain('SHA-256 mismatch; nothing installed');
    expect(await Bun.file(join(prefix, 'bin/ovh')).bytes()).toEqual(before);
  } finally {
    await server.stop(true);
    rmSync(root, { recursive: true, force: true });
  }
}, 45000);

test('installer rejects loopback lookalikes and missing port/path before any download', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ovh-install-http-'));
  try {
    const tools = join(root, 'tools');
    const marker = join(root, 'downloaded');
    mkdirSync(tools);
    await Bun.write(join(tools, 'curl'), Bun.file('tests/fixtures/distribution-curl-sentinel.sh'));
    chmodSync(join(tools, 'curl'), 0o755);
    const roots = (await Bun.file(
      'tests/fixtures/distribution-http-roots.json',
    ).json()) as string[];
    for (const releaseRoot of roots) {
      const child = Bun.spawnSync(['sh', installer, '--prefix', join(root, 'prefix')], {
        env: {
          ...process.env,
          PATH: `${tools}:${process.env.PATH ?? ''}`,
          OVH_RELEASE_ROOT: releaseRoot,
          OVH_CURL_MARKER: marker,
        },
        stdout: 'pipe',
        stderr: 'pipe',
      });
      expect(child.exitCode).toBe(1);
      expect(new TextDecoder().decode(child.stderr)).toMatch(
        /Invalid loopback HTTP|Release root must use HTTPS/,
      );
      expect(existsSync(marker)).toBe(false);
      expect(existsSync(join(root, 'prefix'))).toBe(false);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('native executable rejects mismatched sidecar stamp and stale browser fixture before configuration or listening', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ovh-stale-archive-'));
  try {
    const extract = Bun.spawnSync(['tar', '-xzf', archive, '-C', root]);
    expect(extract.exitCode).toBe(0);
    const metadata = join(root, 'web/meta.json');
    const original = await Bun.file(metadata).text();
    const stamp = JSON.parse(original) as Record<string, unknown>;
    for (const mismatch of ['missing', 'source', 'client']) {
      await Bun.write(
        metadata,
        mismatch === 'missing'
          ? '{}'
          : mismatch === 'source'
            ? JSON.stringify({ ...stamp, sourceVersion: 'obsolete' })
            : original,
      );
      if (mismatch === 'client')
        await Bun.write(join(root, 'web/client.js'), Bun.file('tests/fixtures/stale-client.js'));
      const child = Bun.spawn(
        [join(root, 'ovh'), '--home', join(root, 'unused-home'), '--port', '0'],
        {
          cwd: root,
          env: { PATH: '/nonexistent', HOME: root },
          stdout: 'pipe',
          stderr: 'pipe',
        },
      );
      expect(await child.exited).toBe(1);
      expect(await new Response(child.stdout).text()).toBe('');
      expect(await new Response(child.stderr).text()).toContain(
        'Web-Build veraltet, bun run build',
      );
      expect(existsSync(join(root, 'unused-home'))).toBe(false);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
