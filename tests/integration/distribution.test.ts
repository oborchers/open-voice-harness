import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import {
  mkdtempSync,
  rmSync,
  existsSync,
  mkdirSync,
  chmodSync,
  readlinkSync,
  readdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { nativeTarget } from '../../scripts/distribution';
import { smokeArchive, smokeExecutable } from '../../scripts/distribution-smoke';
import { migrations } from '../../packages/core/src/migrations';
import { migrationBackups } from '../fixtures/runtime-database';

const asset = `ovh-${nativeTarget()}.tar.gz`;
const archive = resolve(`dist/distribution/${asset}`);
const installer = resolve('install/ovh-installer.sh');

test('compiled archive runs outside the checkout with all assets, durable restart and no Bun on PATH', async () => {
  expect(await Bun.file(archive).exists()).toBe(true);
  await smokeArchive(archive);
}, 45000);

test('the compiled archive migrates a v0.4.0 runtime database', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ovh-compiled-migration-'));
  try {
    const home = join(root, 'config');
    const state = join(home, 'state');
    mkdirSync(state, { recursive: true });
    expect(Bun.spawnSync(['tar', '-xzf', archive, '-C', root]).exitCode).toBe(0);
    const path = join(state, 'runtime.sqlite');
    using db = new Database(path);
    db.exec(
      await Bun.file(new URL('../fixtures/runtime-schema-v0.4.0.sql', import.meta.url)).text(),
    );
    db.exec(
      "INSERT INTO issued_tokens VALUES ('fixture-id', 'fixture-digest', 'fixture-sender', 0)",
    );
    expect(db.query('PRAGMA user_version').get()).toEqual({ user_version: 1 });

    const child = Bun.spawnSync([join(root, 'ovh'), 'token', 'list', '--home', home], {
      cwd: root,
      env: { HOME: root, PATH: '/nonexistent' },
      timeout: 15000,
    });
    expect(child.stderr.toString()).toBe('');
    expect(child.exitCode).toBe(0);
    expect(child.stdout.toString()).toBe('fixture-id\tfixture-sender\n');
    expect(db.query('PRAGMA user_version').get()).toEqual({
      user_version: migrations.at(-1)?.version,
    });
    expect(
      db.query("SELECT name FROM sqlite_schema WHERE name='session_questions'").get(),
    ).toBeNull();
    const backups = migrationBackups(path);
    expect(backups).toHaveLength(1);
    using backup = new Database(backups[0], { readonly: true });
    expect(backup.query('PRAGMA user_version').get()).toEqual({ user_version: 1 });
    expect(backup.query('SELECT id FROM issued_tokens').all()).toEqual([{ id: 'fixture-id' }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 45000);

test('a truncated installer piped into sh creates no files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ovh-truncated-installer-'));
  try {
    const prefix = join(root, 'prefix');
    const source = (await Bun.file(installer).text()).split('\n');
    const targets = [
      'work=$(mktemp',
      'tar -xzf',
      'mv -f "$link_stage/ovh"',
      "printf 'Installed ovh",
      'main "$@"',
    ];
    for (const target of targets) {
      const line = source.findIndex((entry) => entry.includes(target));
      expect(line).toBeGreaterThan(0);
      Bun.spawnSync(['sh', '-s', '--', '--archive', archive, '--prefix', prefix], {
        stdin: Buffer.from(source.slice(0, line).join('\n') + '\n'),
        env: { ...process.env, TMPDIR: root },
      });
      expect(readdirSync(root)).toEqual([]);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('installer uses the HTTPS GitHub release URLs and installs all assets through its symlink', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ovh-install-'));
  const prefix = join(root, 'prefix with spaces');
  const requests = join(root, 'requests');
  const curl = join(root, 'curl');
  try {
    await Bun.write(curl, Bun.file('tests/fixtures/distribution-release-curl.sh'));
    chmodSync(curl, 0o755);
    const installRelease = (version: string, download: string, assetRoot?: string) =>
      Bun.spawnSync(['sh', installer, '--version', version, '--prefix', prefix], {
        env: {
          ...process.env,
          PATH: `${root}:${process.env.PATH ?? ''}`,
          OVH_TEST_ARCHIVE: archive,
          OVH_TEST_DOWNLOAD: download,
          OVH_TEST_REQUESTS: requests,
          OVH_TEST_ASSET_ROOT: assetRoot,
        },
      });
    for (const [version, download] of [
      ['v0.1.0', 'download/v0.1.0'],
      ['latest', 'latest/download'],
    ] as const) {
      await Bun.write(requests, '');
      const child = installRelease(version, download);
      expect(child.exitCode).toBe(0);
      expect(child.stdout.toString()).toContain(`Add ${prefix}/bin to PATH`);
      const releaseUrl = `https://github.com/oborchers/open-voice-harness/releases/${download}`;
      expect((await Bun.file(requests).text()).trim().split('\n')).toEqual([
        `${releaseUrl}/${asset}`,
        `https://release-assets.githubusercontent.com/${asset}`,
        `${releaseUrl}/${asset}.sha256`,
      ]);
    }
    await Bun.write(requests, '');
    const denied = installRelease('latest', 'latest/download', 'https://example.invalid');
    expect(denied.exitCode).toBe(1);
    expect(denied.stderr.toString()).toContain('Unexpected release download redirect');
    expect((await Bun.file(requests).text()).trim()).toBe(
      `https://github.com/oborchers/open-voice-harness/releases/latest/download/${asset}`,
    );
    await smokeExecutable(join(prefix, 'bin/ovh'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 45000);

test('local archive install preserves the command on failure and keeps the current and previous versions', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ovh-local-install-'));
  const prefix = join(root, 'prefix');
  const command = join(prefix, 'bin/ovh');
  const localArchive = join(root, asset);
  const localInstall = (destination: string, localPath = process.env.PATH ?? '') =>
    Bun.spawnSync(['sh', installer, '--archive', localArchive, '--prefix', destination], {
      env: { ...process.env, PATH: localPath },
    });
  try {
    await Bun.write(localArchive, Bun.file(archive));
    await Bun.write(`${localArchive}.sha256`, Bun.file(`${archive}.sha256`));
    expect(localInstall(prefix).exitCode).toBe(0);
    const before = readlinkSync(command);
    const failedPrefix = join(root, 'interrupted install');
    const tools = join(root, 'move-tools');
    mkdirSync(tools);
    await Bun.write(join(tools, 'mv'), Bun.file('tests/fixtures/distribution-failed-move.sh'));
    chmodSync(join(tools, 'mv'), 0o755);
    const interrupted = localInstall(failedPrefix, `${tools}:${process.env.PATH ?? ''}`);
    expect(interrupted.exitCode).toBe(23);
    expect(interrupted.stderr.toString()).toContain('simulated failed transfer');
    expect(readdirSync(join(failedPrefix, 'lib/ovh'))).toEqual([]);
    expect(existsSync(join(failedPrefix, 'bin/ovh'))).toBe(false);
    await Bun.write(localArchive, 'changed archive');
    const failure = localInstall(prefix);
    expect(failure.exitCode).toBe(1);
    expect(failure.stderr.toString()).toContain('SHA-256 mismatch; nothing installed');
    expect(readlinkSync(command)).toBe(before);

    const updated = join(root, 'updated');
    mkdirSync(updated);
    expect(Bun.spawnSync(['tar', '-xzf', archive, '-C', updated]).exitCode).toBe(0);
    const lib = join(prefix, 'lib/ovh');
    const installUpdate = async (label: string) => {
      await Bun.write(join(updated, 'web/update-proof.txt'), label);
      expect(
        Bun.spawnSync(['tar', '-czf', localArchive, '-C', updated, 'ovh', 'web']).exitCode,
      ).toBe(0);
      const digest = createHash('sha256')
        .update(await Bun.file(localArchive).bytes())
        .digest('hex');
      await Bun.write(`${localArchive}.sha256`, `${digest}  ${asset}\n`);
      expect(localInstall(prefix).exitCode).toBe(0);
      expect(readlinkSync(command)).toBe(join(lib, digest, 'ovh'));
      expect(await Bun.file(join(lib, digest, 'web/update-proof.txt')).text()).toBe(label);
      return digest;
    };
    const second = await installUpdate('second');
    expect(existsSync(before)).toBe(true);
    const orphan = join(lib, '.stage.99999999.abcd12');
    mkdirSync(orphan);
    const third = await installUpdate('third');
    expect(existsSync(before)).toBe(false);
    expect(readdirSync(lib).sort()).toEqual([second, third].sort());
    expect(localInstall(prefix).exitCode).toBe(0);
    expect(readdirSync(lib).sort()).toEqual([second, third].sort());

    const active = join(lib, `.stage.${process.pid}.abcd12`);
    mkdirSync(active);
    const busy = localInstall(prefix);
    expect(busy.exitCode).toBe(1);
    expect(busy.stderr.toString()).toContain('Another installer is using this prefix');
    expect(existsSync(active)).toBe(true);
    expect(readlinkSync(command)).toBe(join(lib, third, 'ovh'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 45000);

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
      expect(existsSync(join(root, 'unused-home/state/runtime.sqlite'))).toBe(false);
      expect(await Bun.file(join(root, 'unused-home/state/server.log')).text()).toContain(
        'Web-Build veraltet, bun run build',
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
