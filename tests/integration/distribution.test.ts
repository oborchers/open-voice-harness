import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  mkdtempSync,
  rmSync,
  existsSync,
  mkdirSync,
  chmodSync,
  readlinkSync,
  readdirSync,
  statSync,
  lstatSync,
  readFileSync,
  symlinkSync,
  renameSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { distribution, nativeTarget, writeArchive } from '../../scripts/distribution';
import { smokeArchive, smokeExecutable } from '../../scripts/distribution-smoke';
import { lookedToday } from '../fixtures/releases';
import { runtimeSchemaVersion } from '@ovh/core';
import { createReleasedDatabase, migrationBackups } from '../fixtures/runtime-database';
import { client } from './live-tool-helper';
import type { ConversationPage, ConversationView } from '@ovh/core/contracts';
import { updateInstallation } from '@ovh/server';

const asset = `ovh-${nativeTarget()}.tar.gz`;
const archive = resolve(`dist/distribution/${asset}`);
const installer = resolve('install/ovh-installer.sh');

async function releaseFixture(root: string) {
  const curl = join(root, 'curl');
  await Bun.write(curl, Bun.file('tests/fixtures/distribution-release-curl.sh'));
  chmodSync(curl, 0o755);
  return {
    HOME: root,
    TMPDIR: root,
    PATH: `${root}:/usr/bin:/bin`,
    OVH_TEST_ARCHIVE: archive,
    OVH_TEST_DOWNLOAD: 'latest/download',
    OVH_TEST_REQUESTS: join(root, 'requests'),
  };
}

/** Member headers of a .tar.gz, read directly because tar hides extended headers in its listing. */
function tarHeaders(bytes: Uint8Array<ArrayBuffer>) {
  const data = Bun.gunzipSync(bytes);
  const text = (from: number, length: number) =>
    new TextDecoder().decode(data.subarray(from, from + length)).split('\0')[0]!;
  const headers: { name: string; type: string; mode: number; body: string }[] = [];
  for (let at = 0; at + 512 <= data.length && data[at] !== 0;) {
    const size = parseInt(text(at + 124, 12), 8);
    const type = text(at + 156, 1);
    const extended = type === 'x' || type === 'g';
    headers.push({
      name: text(at, 100),
      type,
      mode: parseInt(text(at + 100, 8), 8),
      body: extended ? text(at + 512, size) : '',
    });
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return headers;
}

test('release archives carry no file attributes and keep permissions', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ovh-archive-'));
  try {
    const program = join(root, 'ovh');
    await Bun.write(program, 'program');
    await Bun.write(join(root, 'notes'), 'text');
    chmodSync(program, 0o755);
    chmodSync(join(root, 'notes'), 0o644);
    // macOS also adds com.apple.provenance to files on its own.
    if (process.platform === 'darwin')
      expect(Bun.spawnSync(['xattr', '-w', 'com.example.probe', 'value', program]).exitCode).toBe(
        0,
      );
    const written = join(root, 'archive.tar.gz');
    writeArchive(written, root, ['ovh', 'notes']);
    const headers = tarHeaders(await Bun.file(written).bytes());
    expect(headers.filter(({ body }) => body.includes('xattr'))).toEqual([]);
    expect(headers.map(({ name, mode }) => [name, mode & 0o777])).toEqual([
      ['ovh', 0o755],
      ['notes', 0o644],
    ]);
    // The archive that was built for this run.
    const built = tarHeaders(await Bun.file(archive).bytes());
    expect(built.filter(({ body }) => body.includes('xattr'))).toEqual([]);
    expect(built.find(({ name }) => name === 'ovh')!.mode & 0o111).toBe(0o111);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('update explains Homebrew and leaves unverified archive layouts alone', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ovh-update-origins-'));
  try {
    const env = await releaseFixture(root);
    const digest = (await Bun.file(`${archive}.sha256`).text()).split(' ')[0]!;
    const layouts = [
      { dir: 'Cellar/ovh/0.8.1/libexec', origin: 'brew upgrade --formula oborchers/tap/ovh' },
      { dir: 'lib/ovh', origin: 'Installation method could not be verified' },
      { dir: `lib/ovh/${digest}`, origin: 'Installation method could not be verified' },
    ];
    for (const [index, layout] of layouts.entries()) {
      const prefix = join(root, String(index));
      const executable = join(prefix, layout.dir, 'ovh');
      const command = join(prefix, 'bin/ovh');
      mkdirSync(join(prefix, layout.dir), { recursive: true });
      mkdirSync(join(prefix, 'bin'));
      expect(Bun.spawnSync(['tar', '-xzf', archive, '-C', join(prefix, layout.dir)]).exitCode).toBe(
        0,
      );
      if (index === 0) {
        const keg = join(prefix, 'Cellar/ovh/0.8.1');
        await Bun.write(
          join(keg, 'INSTALL_RECEIPT.json'),
          JSON.stringify({ source: { tap: 'oborchers/tap' } }),
        );
        mkdirSync(join(keg, 'bin'));
        symlinkSync('../libexec/ovh', join(keg, 'bin/ovh'));
        symlinkSync('../Cellar/ovh/0.8.1/bin/ovh', command);
      } else {
        symlinkSync(executable, command);
      }
      const before = lstatSync(command);
      const result = Bun.spawnSync([command, 'update'], { env });
      expect(result.exitCode).toBe(0);
      expect(result.stdout.toString()).toContain(layout.origin);
      expect(result.stdout.toString()).toContain('restart OVH');
      expect(updateInstallation({ executable: command, installer: 'exit 1' })).toContain(
        layout.origin,
      );
      expect(statSync(executable).ino).toBe(statSync(command).ino);
      expect(lstatSync(command).ino).toBe(before.ino);
      expect(existsSync(join(prefix, layout.dir, '.ovh-installer-receipt'))).toBe(false);
    }
    expect(existsSync(env.OVH_TEST_REQUESTS)).toBe(false);
    expect(existsSync(join(root, '.ovh'))).toBe(false);

    const source = Bun.spawnSync([process.execPath, resolve('apps/cli/index.ts'), 'update'], {
      env,
    });
    expect(source.exitCode).toBe(0);
    expect(source.stdout.toString()).toContain('Update your checkout');
    expect(updateInstallation()).toContain('Update your checkout');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 45000);

async function withInstalledServer<T>(
  command: string,
  root: string,
  use: (url: string) => Promise<T>,
): Promise<T> {
  lookedToday(join(root, 'home'));
  const process = Bun.spawn([command, '--home', join(root, 'home'), '--port', '0', '--no-open'], {
    cwd: root,
    env: { HOME: root, PATH: '/nonexistent' },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const timeout = setTimeout(() => process.kill('SIGKILL'), 15000);
  try {
    const reader = process.stdout.getReader();
    let output = '';
    while (!output.includes('\n')) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error(await new Response(process.stderr).text());
      output += new TextDecoder().decode(chunk.value);
    }
    reader.releaseLock();
    const result = await use(output.split('\n')[0]!);
    process.kill('SIGTERM');
    expect(await process.exited).toBe(0);
    return result;
  } finally {
    clearTimeout(timeout);
    if (process.exitCode === null) {
      process.kill('SIGKILL');
      await process.exited;
    }
  }
}

test('archive update verifies the release, preserves failures, and restarts with the same conversation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ovh-update-archive-'));
  const prefix = join(root, 'custom prefix');
  const command = join(prefix, 'bin/ovh');
  try {
    const env = await releaseFixture(root);
    const original = Bun.spawnSync(['sh', installer, '--archive', archive, '--prefix', prefix], {
      env,
    });
    expect(original.exitCode).toBe(0);
    const cli = (...args: string[]) => Bun.spawnSync([command, ...args], { env, cwd: root });
    const initialLink = readlinkSync(command);
    const initialVersion = cli('--version').stdout.toString();
    expect(updateInstallation({ executable: command, installer: 'exit 0' })).toContain(
      'restart OVH',
    );
    expect(() => updateInstallation({ executable: command, installer: 'exit 1' })).toThrow(
      'run ovh update again',
    );
    const help = cli('update', '--help');
    expect(help.exitCode).toBe(0);
    expect(help.stdout.toString()).toContain('Update an installer-managed archive');
    expect(existsSync(env.OVH_TEST_REQUESTS)).toBe(false);

    const tag = 'v9000.0.0';
    const candidate = await distribution(nativeTarget(), { output: join(root, 'candidate'), tag });
    const checksum = await Bun.file(`${candidate}.sha256`).text();
    await Bun.write(`${candidate}.sha256`, '0'.repeat(64) + `  ${asset}\n`);
    const runUpdate = (error?: string) =>
      Bun.spawnSync([command, 'update'], {
        cwd: root,
        env: {
          ...env,
          OVH_INSTALL_PREFIX: join(root, 'wrong-prefix'),
          OVH_TEST_ARCHIVE: candidate,
          OVH_TEST_DOWNLOAD_ERROR: error,
        },
        timeout: 10000,
      });
    for (const [error, detail] of [
      ['offline', 'network unavailable'],
      ['partial', 'transfer interrupted'],
      [undefined, 'SHA-256 mismatch'],
    ] as const) {
      const result = runUpdate(error);
      expect(result.exitCode).toBe(1);
      expect(result.stderr.toString()).toContain(detail);
      expect(result.stderr.toString()).toContain('run ovh update again');
      expect(readlinkSync(command)).toBe(initialLink);
      expect(cli('--version').stdout.toString()).toBe(initialVersion);
      expect(readdirSync(join(prefix, 'lib/ovh'))).toHaveLength(1);
    }
    expect(existsSync(join(root, '.ovh'))).toBe(false);
    await Bun.write(`${candidate}.sha256`, checksum);
    const digest = checksum.split(' ')[0]!;
    const retained = join(prefix, 'lib/ovh', digest);
    mkdirSync(retained);
    expect(Bun.spawnSync(['tar', '-xzf', candidate, '-C', retained]).exitCode).toBe(0);
    await Bun.write(join(retained, '.ovh-installer-receipt'), `ovh-installer-v1 ${digest}\n`);
    const verifyRejectedTarget = () => {
      const result = runUpdate();
      expect(result.exitCode).toBe(1);
      expect(result.stderr.toString()).toContain('Existing archive directory is incomplete');
      expect(readlinkSync(command)).toBe(initialLink);
      expect(cli('--version').stdout.toString()).toBe(initialVersion);
    };
    for (const file of ['ovh', 'web/client.js']) {
      const missing = join(root, 'missing-file');
      renameSync(join(retained, file), missing);
      verifyRejectedTarget();
      renameSync(missing, join(retained, file));
    }
    chmodSync(join(retained, 'ovh'), 0o644);
    verifyRejectedTarget();
    chmodSync(join(retained, 'ovh'), 0o755);
    await Bun.write(
      join(root, 'home/config.toml'),
      'config_version=1\n[profile.live]\nadapter="fake"\n',
    );
    const text = 'Keep this conversation after the update.';
    const saved = await withInstalledServer(command, root, async (url) => {
      const request = (path: string, init?: RequestInit) =>
        fetch(new URL(path, url), { ...init, signal: AbortSignal.timeout(5000) });
      const cleanup: (() => void)[] = [];
      try {
        const updates = await request('v1/settings/updates', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Origin: new URL(url).origin },
          body: JSON.stringify({ enabled: false }),
        });
        expect(updates.status).toBe(200);
        await client(url, cleanup);
        const page = (await (await request('v1/conversations')).json()) as ConversationPage;
        const path = `v1/conversations/${page.selectedId}`;
        const sent = await request(`${path}/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'keep-conversation' },
          body: JSON.stringify({ text }),
        });
        expect(sent.status).toBe(200);
        const saved = (await (await request(path)).json()) as ConversationView;
        expect(saved.entries.map(({ text, role }) => ({ text, role }))).toContainEqual({
          text,
          role: 'user',
        });
        const updated = runUpdate();
        expect(updated.stderr.toString()).toBe('');
        expect(updated.exitCode).toBe(0);
        expect(updated.stdout.toString()).toContain('restart OVH');
        expect(await (await request('healthz')).text()).toBe(`ok ${initialVersion}`);
        expect(await (await request('v1/settings/updates')).json()).toEqual({
          enabled: false,
          runningVersion: initialVersion.trim(),
          status: 'disabled',
        });
        return saved;
      } finally {
        for (const close of cleanup) close();
      }
    });
    expect(readlinkSync(command)).not.toBe(initialLink);
    expect(existsSync(initialLink)).toBe(true);
    expect(existsSync(join(root, 'wrong-prefix'))).toBe(false);
    const nextVersion = tag.slice(1) + '\n';
    expect(cli('--version').stdout.toString()).toBe(nextVersion);
    const active = lstatSync(command);
    const repeat = runUpdate();
    expect(repeat.exitCode).toBe(0);
    expect(repeat.stdout.toString()).toContain('already matches the latest release');
    expect(lstatSync(command).ino).toBe(active.ino);
    expect(readdirSync(join(prefix, 'lib/ovh'))).toHaveLength(2);
    await withInstalledServer(command, root, async (url) => {
      expect(await (await fetch(url + 'healthz')).text()).toBe(`ok ${nextVersion}`);
      expect(await (await fetch(url + 'v1/settings/updates')).json()).toEqual({
        enabled: false,
        runningVersion: nextVersion.trim(),
        status: 'disabled',
      });
      const page = (await (await fetch(url + 'v1/conversations')).json()) as ConversationPage;
      expect(page.selectedId).toBe(saved.conversation.id);
      const reopened = (await (
        await fetch(url + `v1/conversations/${page.selectedId}`)
      ).json()) as ConversationView;
      expect(reopened.entries).toEqual(saved.entries);
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60000);

test('compiled archive runs outside the checkout with all assets, durable restart and no Bun on PATH', async () => {
  expect(await Bun.file(archive).exists()).toBe(true);
  await smokeArchive(archive);
}, 45000);

test('the compiled archive opens a v0.14.0 database and rejects an older one', () => {
  const root = mkdtempSync(join(tmpdir(), 'ovh-compiled-schema-'));
  try {
    const home = join(root, 'config');
    expect(Bun.spawnSync(['tar', '-xzf', archive, '-C', root]).exitCode).toBe(0);
    const path = join(home, 'state', 'runtime.sqlite');
    using db = createReleasedDatabase(path);
    db.exec(
      "INSERT INTO issued_tokens VALUES ('fixture-id', 'fixture-digest', 'fixture-sender', 0)",
    );
    const list = () =>
      Bun.spawnSync([join(root, 'ovh'), 'token', 'list', '--home', home], {
        cwd: root,
        env: { HOME: root, PATH: '/nonexistent' },
        timeout: 15000,
      });

    const current = list();
    expect(current.stderr.toString()).toBe('');
    expect(current.exitCode).toBe(0);
    expect(current.stdout.toString()).toBe('fixture-id\tfixture-sender\n');
    expect(db.query('PRAGMA user_version').get()).toEqual({
      user_version: runtimeSchemaVersion,
    });

    const upgradeBackups = migrationBackups(path);
    expect(upgradeBackups).toHaveLength(1);

    db.exec('PRAGMA journal_mode=DELETE; PRAGMA user_version=20');
    const before = readFileSync(path);
    const older = list();
    expect(older.exitCode).toBe(1);
    expect(older.stderr.toString()).toContain('Start OVH v0.14.0 once');
    expect(readFileSync(path)).toEqual(before);
    expect(migrationBackups(path)).toEqual(upgradeBackups);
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
    const packageArchive = async (directory: string) => {
      expect(
        Bun.spawnSync(['tar', '-czf', localArchive, '-C', directory, 'ovh', 'web']).exitCode,
      ).toBe(0);
      const digest = createHash('sha256')
        .update(await Bun.file(localArchive).bytes())
        .digest('hex');
      await Bun.write(`${localArchive}.sha256`, `${digest}  ${asset}\n`);
      return digest;
    };
    const empty = join(root, 'empty executable');
    await Bun.write(join(empty, 'ovh'), '');
    await Bun.write(join(empty, 'web/index.html'), '<!doctype html>');
    await packageArchive(empty);
    const incomplete = localInstall(prefix);
    expect(incomplete.exitCode).toBe(1);
    expect(incomplete.stderr.toString()).toContain('Incomplete distribution');
    expect(readlinkSync(command)).toBe(before);
    expect(Bun.spawnSync([command, '--version']).exitCode).toBe(0);

    const installUpdate = async (label: string) => {
      await Bun.write(join(updated, 'web/update-proof.txt'), label);
      const digest = await packageArchive(updated);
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
