/** What two processes of the probes share: the money of a limit and the lock of a provider. */
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lockProvider, SpendLedger } from '../live/tool-choice/ledger';

const inProcess = (folder: string, code: string) =>
  Bun.spawn(
    [
      process.execPath,
      '-e',
      `import { lockProvider, SpendLedger } from './tests/live/tool-choice/ledger';
       const folder = ${JSON.stringify(folder)};
       ${code}`,
    ],
    { stdout: 'pipe', stderr: 'pipe' },
  );

async function folder(use: (path: string) => Promise<void>): Promise<void> {
  const path = mkdtempSync(join(tmpdir(), 'ovh-ledger-processes-'));
  try {
    await use(path);
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
}

test('of two processes at a limit with room for one run, exactly one starts', async () => {
  await folder(async (path) => {
    const spend = `const ledger = new SpendLedger({
         probe: 'test', folder, limits: { month: 0.1, release: null },
       });
       await Bun.stdin.text();
       process.stdout.write(ledger.reserve('a', 0.08) === undefined ? 'stopped' : 'started');`;
    const code = spend.replace('await Bun.stdin.text();', 'await Bun.sleep(100);');
    const both = [inProcess(path, code), inProcess(path, code)];
    const said = await Promise.all(both.map((child) => new Response(child.stdout).text()));
    expect(said.sort()).toEqual(['started', 'stopped']);
  });
});

test('one release check of a provider at a time, and a killed one releases its lock', async () => {
  await folder(async (path) => {
    const holder = inProcess(
      path,
      `lockProvider('gpt-live', folder);
       process.stdout.write('held');
       await Bun.sleep(30000);`,
    );
    await holder.stdout.getReader().read();
    expect(() => lockProvider('gpt-live', path)).toThrow('Another release check of gpt-live');
    // The other provider has its own lock.
    lockProvider('gemini-live', path)();
    holder.kill('SIGKILL');
    await holder.exited;
    lockProvider('gpt-live', path)();
    new SpendLedger({ probe: 'test', folder: path }).close();
  });
}, 30000);
