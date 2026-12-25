import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

declare const OVH_INSTALLER_SCRIPT: string | undefined;

type Installation =
  { kind: 'source' | 'homebrew' | 'unknown' } | { kind: 'archive'; prefix: string; digest: string };

function isHomebrew(executable: string): boolean {
  const libexec = dirname(executable);
  const keg = dirname(libexec);
  const formula = dirname(keg);
  if (
    basename(executable) !== 'ovh' ||
    basename(libexec) !== 'libexec' ||
    basename(formula) !== 'ovh' ||
    basename(dirname(formula)) !== 'Cellar'
  )
    return false;
  const receipt = JSON.parse(readFileSync(join(keg, 'INSTALL_RECEIPT.json'), 'utf8')) as {
    source?: { tap?: string };
  };
  return receipt?.source?.tap === 'oborchers/tap';
}

function detectInstallation(path: string | undefined): Installation {
  if (!path) return { kind: 'source' };
  try {
    const executable = realpathSync(path);
    if (isHomebrew(executable)) return { kind: 'homebrew' };
    const directory = dirname(executable);
    const digest = basename(directory);
    const root = dirname(directory);
    const prefix = dirname(dirname(root));
    if (root !== join(prefix, 'lib/ovh') || !/^[0-9a-f]{64}$/.test(digest))
      return { kind: 'unknown' };
    const command = join(prefix, 'bin/ovh');
    const receipt = join(directory, '.ovh-installer-receipt');
    if (
      lstatSync(command).isSymbolicLink() &&
      realpathSync(command) === executable &&
      basename(executable) === 'ovh' &&
      lstatSync(receipt).isFile() &&
      readFileSync(receipt, 'utf8') === `ovh-installer-v1 ${digest}\n`
    )
      return { kind: 'archive', prefix, digest };
  } catch {
    // Missing or unreadable installation metadata cannot authorize an update.
  }
  return { kind: 'unknown' };
}

const restart =
  'After updating, restart OVH using the same command or service. Your data stays in the OVH home. To restore older data, see "Restore old data after an update" (docs/restore-after-update.md) in the OVH repository.';

const instructions = {
  archive: 'Run ovh update.',
  homebrew: 'Run brew upgrade --formula oborchers/tap/ovh.',
  source: 'Update your checkout, then run bun install --frozen-lockfile and bun run build.',
  unknown:
    'Installation method could not be verified. Update it using its original installation method.',
};

function bundledUpdater() {
  if (typeof OVH_INSTALLER_SCRIPT !== 'undefined')
    return { executable: process.execPath, installer: OVH_INSTALLER_SCRIPT };
}

/** The nearest folder above the running code that holds the lockfile. */
function checkoutRoot(directory: string): string | undefined {
  if (existsSync(join(directory, 'bun.lock'))) return directory;
  const parent = dirname(directory);
  return parent === directory ? undefined : checkoutRoot(parent);
}

/** The one command that updates this installation from any folder on the server's computer. */
function updateCommand(kind: Installation['kind'], source: string): string | undefined {
  if (kind === 'archive') return 'ovh update';
  if (kind === 'homebrew') return 'brew upgrade --formula oborchers/tap/ovh';
  const root = kind === 'source' ? checkoutRoot(source) : undefined;
  if (!root) return;
  const folder = `'${root.replaceAll("'", `'\\''`)}'`;
  return `cd ${folder} && git pull && bun install --frozen-lockfile && bun run build`;
}

function updateAdvice(kind: Installation['kind']): string {
  return `${instructions[kind]} ${restart}`;
}

export function installationUpdate(
  executable = bundledUpdater()?.executable,
  source = import.meta.dir,
) {
  const { kind } = detectInstallation(executable);
  return { instructions: updateAdvice(kind), command: updateCommand(kind, source) };
}

export function updateInstallation(bundle = bundledUpdater()): string {
  const installation = detectInstallation(bundle?.executable);
  if (installation.kind !== 'archive') return updateAdvice(installation.kind);
  const { status, error } = spawnSync(
    '/bin/sh',
    ['-s', '--', '--prefix', installation.prefix, '--update-from', installation.digest],
    { input: bundle?.installer, stdio: ['pipe', 'inherit', 'inherit'] },
  );
  if (status !== 0) {
    const detail = error ? ` (${error.message})` : '';
    throw new Error(`Archive update failed${detail}. Resolve the error and run ovh update again.`);
  }
  return restart;
}
