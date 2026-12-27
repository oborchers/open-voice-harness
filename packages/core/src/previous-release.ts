// TRANSITION CODE for the update from v0.14.0. Delete this file and every use of it after the
// next release. AGENTS.md names the rule.
//
// v0.14.0 wrote the lines below itself and v0.15.0 left them in the file. None of them may stop
// the start, and reading them never switches on anything that was off. The lines that name a
// provider are in the same file of the live package.
type Warn = (message: string) => void;
type Table = { [key: string]: unknown };

const table = (value: unknown): Table | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Table) : undefined;

/** `ovh setup` wrote this adapter, so it must not start paid summaries now. */
function withoutSummaryAdapter(profile: Table, warn?: Warn): void {
  const summary = table(profile['summary']);
  if (summary?.['adapter'] !== 'none') return;
  const kept: Table = { ...summary, enabled: false };
  delete kept['adapter'];
  profile['summary'] = kept;
  warn?.(
    'Reading adapter = "none" in [profile.summary] as enabled = false. Write that line instead.',
  );
}

/** Settings wrote this table for client delegation, which no longer exists. */
function withoutVoiceAgentTargets(profile: Table, warn?: Warn): void {
  if (profile['voice_agent_targets'] === undefined) return;
  delete profile['voice_agent_targets'];
  warn?.('Ignoring profile.voice_agent_targets. You can delete it.');
}

/** One configuration file of v0.14.0 as this release reads it. */
export function withoutPreviousRelease(value: unknown, warn?: Warn): unknown {
  const source = table(value);
  const old = table(source?.['profile']);
  if (!source || !old) return value;
  const profile = { ...old };
  withoutSummaryAdapter(profile, warn);
  withoutVoiceAgentTargets(profile, warn);
  return { ...source, profile };
}
