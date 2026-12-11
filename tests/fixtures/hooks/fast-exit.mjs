import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
const source = readFileSync(process.argv[2], 'utf8').replace("'./tool-output'", JSON.stringify(pathToFileURL(join(dirname(process.argv[2]), 'tool-output.ts')).href));
const original = "import { spawn } from 'node:child_process';";
if (!source.includes(original)) throw new Error('Hook runner spawn seam changed');
// Execute the real runner with child termination independent of OS timing.
const fake = new URL('./child.mjs', import.meta.url).href;
const executable = new Bun.Transpiler({loader:'ts'}).transformSync(source.replace(original, `import { spawn } from '${fake}';`));
const directory = mkdtempSync(join(tmpdir(), 'ovh-fast-exit-'));
let timer;
try {
  const path = join(directory, 'runner.mjs');
  writeFileSync(path, executable);
  const { ToolProcesses } = await import(pathToFileURL(path).href);
  const processes = new ToolProcesses('.', 1024);
  const deadline = new Promise((_, reject) => {timer = setTimeout(() => reject(new Error('Fast child exit was missed')), 200);});
  const mode = process.argv[3];
  const result = await Promise.race([processes.run(['false'], '{"fixture":true}', mode ? 1000 : 50), deadline]);
  const expectedCode = mode === 'signal-before-return' ? -1 : 1;
  if (result.exitCode !== expectedCode || result.timedOut) throw new Error('Unexpected hook result');
} finally {
  clearTimeout(timer);
  rmSync(directory, {recursive:true,force:true});
}
