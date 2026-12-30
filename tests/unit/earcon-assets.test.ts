import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, truncateSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { effectiveConfig } from '@ovh/core';
import { configuredEarcons } from '../../packages/server/src/platform/earcon-assets';
import { earconWav, invalidEarconWavs } from '../fixtures/earcons';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'ovh-earcon-assets-'));
  const home = join(root, 'home');
  const cwd = join(root, 'project');
  mkdirSync(join(home, 'earcons'), { recursive: true });
  mkdirSync(cwd);
  const warnings: string[] = [];
  const warn = (message: string) => warnings.push(message);
  const workspace = (paths: Record<string, string>, trusted = false) => ({
    home,
    cwd,
    config: effectiveConfig(
      [{ name: 'global', value: { config_version: 1, profile: { earcon_assets: paths } } }],
      trusted,
    ),
  });
  return {
    root,
    home,
    cwd,
    workspace,
    warnings,
    load: (paths: Record<string, string>, trusted = false) =>
      configuredEarcons(workspace(paths, trusted), warn),
    close: () => rmSync(root, { force: true, recursive: true }),
  };
}

test('only configured WAV slots are served, stock paths and individually disabled tones are preserved', async () => {
  const f = fixture();
  try {
    const bytes = earconWav(true);
    writeFileSync(join(f.home, 'earcons', 'custom.wav'), bytes);
    const assets = f.load({ ready: 'earcons/custom.wav', ended: '' });
    expect(assets.paths['ended']).toBe('');
    expect(assets.paths['lost']).toBe('/earcons/lost.wav');
    const names = [
      'dialing',
      'ready',
      'ended',
      'lost',
      'restored',
      'standby',
      'wake',
      'working',
      'done',
    ];
    const all = f.load(Object.fromEntries(names.map((name) => [name, 'earcons/custom.wav'])));
    expect(new Set(Object.values(all.paths)).size).toBe(names.length);
    for (const name of names) {
      const tone = all.asset(new Request(`http://localhost${all.paths[name]!}`))!;
      expect(new Uint8Array(await tone.arrayBuffer())).toEqual(bytes);
    }
    const url = assets.paths['ready']!;
    expect(url).toMatch(/^\/earcons\/custom\/[a-f0-9]{64}\.wav$/);
    const response = assets.asset(new Request(`http://localhost${url}?version=1`))!;
    expect(response.headers.get('content-type')).toBe('audio/wav');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    expect(assets.asset(new Request(`http://localhost${url}`, { method: 'POST' }))).toBeUndefined();
    expect(
      assets.asset(new Request('http://localhost/earcons/custom/not-configured.wav')),
    ).toBeUndefined();
    expect(
      assets.asset(new Request(`http://localhost${join(f.home, 'earcons/custom.wav')}`)),
    ).toBeUndefined();
    const empty = f.workspace({});
    delete empty.config.values.profile.earcon_assets;
    expect(configuredEarcons(empty).paths).toEqual({});
  } finally {
    f.close();
  }
});

test('a project file needs trust and escaping symlinks warn and fall back without exposing the target', () => {
  const f = fixture();
  try {
    const file = join(f.cwd, 'connect.wav');
    writeFileSync(file, earconWav());
    expect(f.load({ ready: file }).paths['ready']).toBe('/earcons/ready.wav');
    expect(f.warnings.at(-1)).toContain('trusted project');
    expect(f.load({ ready: file }, true).paths['ready']).toContain('/earcons/custom/');
    const outside = join(f.root, 'outside.wav');
    writeFileSync(outside, earconWav());
    symlinkSync(outside, join(f.home, 'earcons', 'escape.wav'));
    expect(f.load({ ready: 'earcons/escape.wav' }, true).paths['ready']).toBe('/earcons/ready.wav');
    expect(f.warnings.at(-1)).toContain('trusted project');
  } finally {
    f.close();
  }
});

test('invalid WAV type, structure, size and regular-file checks warn and use the stock slot', () => {
  const f = fixture();
  try {
    const path = join(f.home, 'earcons', 'custom.wav');
    for (const invalid of invalidEarconWavs()) {
      writeFileSync(path, invalid);
      expect(f.load({ ready: path }).paths['ready']).toBe('/earcons/ready.wav');
      expect(f.warnings.at(-1)).toContain('Invalid earcon ready');
    }
    truncateSync(path, 5 * 1024 * 1024 + 1);
    expect(f.load({ ended: path }).paths['ended']).toBe('/earcons/ended.wav');
    expect(f.warnings.at(-1)).toContain('5 MiB');
    mkdirSync(join(f.home, 'earcons', 'directory.wav'));
    expect(f.load({ ready: 'earcons/directory.wav' }).paths['ready']).toBe('/earcons/ready.wav');
    expect(f.warnings.at(-1)).toContain('must be a file');
    writeFileSync(join(f.home, 'earcons', 'wrong.mp3'), earconWav());
    expect(f.load({ ready: 'earcons/wrong.mp3' }).paths['ready']).toBe('/earcons/ready.wav');
    expect(f.warnings.at(-1)).toContain('require a WAV');
    expect(f.load({ ready: 'earcons/missing.wav' }).paths['ready']).toBe('/earcons/ready.wav');
    expect(f.warnings.at(-1)).toContain('Using stock sound /earcons/ready.wav');
    expect(f.load({ custom: 'earcons/missing.wav' }).paths['custom']).toBe('');
    expect(f.warnings.at(-1)).toContain('Disabled: no stock sound');
  } finally {
    f.close();
  }
});

test('a missing replacement affects only its own slot and leaves valid and disabled slots intact', async () => {
  const f = fixture();
  try {
    const bytes = earconWav();
    writeFileSync(join(f.home, 'earcons', 'valid.wav'), bytes);
    const assets = f.load({ ready: 'earcons/missing.wav', ended: 'earcons/valid.wav', lost: '' });
    expect(assets.paths['ready']).toBe('/earcons/ready.wav');
    expect(assets.paths['lost']).toBe('');
    expect(assets.paths['ended']).toContain('/earcons/custom/');
    const response = assets.asset(new Request(`http://localhost${assets.paths['ended']!}`))!;
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    expect(f.warnings).toHaveLength(1);
    expect(f.warnings[0]).toContain('Invalid earcon ready (earcons/missing.wav)');
  } finally {
    f.close();
  }
});
