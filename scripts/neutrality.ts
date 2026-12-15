import { existsSync, readFileSync } from 'node:fs';
import { withoutGitEnvironment } from './environment';
import policy from './neutrality-policy.json';

type PrivatePatterns = { patterns: { label: string; pattern: string }[] };
export function privatePatterns(path = process.env['OVH_PRIVATE_PATTERNS']): PrivatePatterns {
  if (!path || !existsSync(path)) {
    console.log('Neutrality: no private patterns loaded. Generic checks remain active.');
    return { patterns: [] };
  }
  const value = JSON.parse(readFileSync(path, 'utf8')) as PrivatePatterns;
  if (!Array.isArray(value.patterns) || value.patterns.length === 0)
    throw new Error('Private patterns must contain a nonempty patterns array');
  for (const entry of value.patterns) {
    if (!entry.label || !entry.pattern) throw new Error('Private pattern needs label and pattern');
    new RegExp(entry.pattern, 'i');
  }
  console.log(`Neutrality: loaded ${value.patterns.length} private patterns.`);
  return value;
}
export function trackedNeutrality(
  path: string,
  text: string,
  privateConfig: PrivatePatterns,
): string[] {
  const errors: string[] = [];
  for (const rule of policy.rules) {
    const exception = policy.exceptions.find(
      (entry) =>
        entry.rules.includes(rule.label) &&
        new RegExp(entry.path).test(path) &&
        entry.reason.length > 0,
    );
    if (exception && !exception.literal) continue;
    const checked = exception?.literal ? text.replaceAll(exception.literal, ' ') : text;
    if (new RegExp(rule.pattern, 'i').test(`${path}\n${checked}`))
      errors.push(`${path}: ${rule.label}`);
  }
  const privateText = policy.publicReferences.reduce(
    (value, entry) =>
      new RegExp(entry.path).test(path) ? value.replace(new RegExp(entry.pattern, 'g'), '') : value,
    text,
  );
  for (const rule of privateConfig.patterns)
    if (new RegExp(rule.pattern, 'i').test(`${path}\n${privateText}`))
      errors.push(`${path}: ${rule.label}`);
  return errors;
}
export function scanTracked(privateConfig = privatePatterns()): void {
  const git = Bun.spawnSync(['git', 'ls-files', '-z', '--cached'], {
    env: withoutGitEnvironment(),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (git.exitCode !== 0) throw new Error('Cannot list tracked files for neutrality scan');
  const paths = new TextDecoder().decode(git.stdout).split('\0').filter(Boolean);
  const errors = paths.flatMap((path) =>
    trackedNeutrality(path, readFileSync(path, 'utf8'), privateConfig),
  );
  if (errors.length) throw new Error(errors.join('\n'));
  console.log(`Neutrality: ${paths.length} tracked files checked.`);
}
if (import.meta.main) scanTracked();
