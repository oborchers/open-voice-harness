// TRANSITION CODE for the update from v0.14.0, the previous release. Delete this file and every
// use of it after the next release. AGENTS.md names the rule.
//
// v0.14.0 accepted the lines below. None of them may stop the start, and reading them never
// allows or switches on anything that was off, nor drops a cost limit. The lines that name a
// provider are in the same file of the live package.
type Warn = (message: string) => void;
type Table = { [key: string]: unknown };

const table = (value: unknown): Table | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Table) : undefined;

/** Lines that are ignored wherever a configuration file has them. */
const removedLines = {
  idle: ['inputBufferSeconds'],
  recovery: ['bufferSeconds'],
  player: ['startupMs', 'minMs', 'maxMs', 'backlogMs', 'trimBacklogSilence'],
  report: ['backlogMs', 'sustainedBacklogSeconds'],
};

function withoutRemovedLines(profile: Table, warn?: Warn): void {
  for (const [name, keys] of Object.entries(removedLines)) {
    const block = table(profile[name]);
    const ignored = keys.filter((key) => block && Object.hasOwn(block, key));
    if (!block || !ignored.length) continue;
    const kept = { ...block };
    for (const key of ignored) delete kept[key];
    profile[name] = kept;
    warn?.(`Ignoring ${ignored.join(', ')} in [profile.${name}]. You can delete them.`);
  }
}

const retiredReplyBridge = 'reply_bridge_token_id';
function withoutReplyBridge(config: Table, warn?: Warn): void {
  const auth = table(config['auth']);
  if (!auth || !Object.hasOwn(auth, retiredReplyBridge)) return;
  const kept = { ...auth };
  delete kept[retiredReplyBridge];
  config['auth'] = kept;
  warn?.('Ignoring removed auth.reply_bridge_token_id. Remove it from the configuration.');
}

/** Titles stay on only where the file itself shows the model that made them. */
function withoutTitleModel(profile: Table, warn?: Warn): void {
  const source = profile['conversation_title_model'];
  if (source === undefined) return;
  const adapter = table(profile['summary'])?.['adapter'];
  const made =
    (source === 'text' && profile['dispatcher'] !== undefined) ||
    (source === 'summary' && adapter !== undefined && adapter !== 'none');
  delete profile['conversation_title_model'];
  const off = !made && profile['conversation_titles'] === undefined;
  if (off) profile['conversation_titles'] = false;
  warn?.(
    off
      ? 'Reading conversation_title_model as conversation_titles = false, so titles stay off. Write that line instead.'
      : 'Ignoring conversation_title_model. Titles now use the voice provider. You can delete the line.',
  );
}

const retiredSummaryKeys = [
  'adapter',
  'model',
  'api_key',
  'credentialSource',
  'reasoningEffort',
  'store',
  'networkIdleMs',
  'inputUsdPerMillion',
  'outputUsdPerMillion',
  'contextWindowTokens',
];
function withoutSummaryConnection(profile: Table, warn?: Warn): void {
  const summary = table(profile['summary']);
  const present = retiredSummaryKeys.filter((key) => summary && Object.hasOwn(summary, key));
  if (!summary || !present.length) return;
  const kept = { ...summary };
  for (const key of present) delete kept[key];
  // Only this adapter used the provider. Any other one must not start paid summaries now.
  const adapter = summary['adapter'];
  const off = adapter !== undefined && adapter !== 'responses';
  if (off) kept['enabled'] = false;
  profile['summary'] = kept;
  warn?.(
    off
      ? `Reading adapter = ${JSON.stringify(adapter)} in [profile.summary] as enabled = false. Write that line instead.`
      : `Ignoring ${present.join(', ')} in [profile.summary]. Summaries now use the voice provider. You can delete these lines.`,
  );
}

function withoutDispatcher(profile: Table, warn?: Warn): void {
  if (profile['dispatcher'] === undefined) return;
  delete profile['dispatcher'];
  warn?.(
    'Ignoring [profile.dispatcher]. The voice provider now answers typed messages. You can delete the block.',
  );
}

/** One configuration file of v0.14.0 as this release reads it. */
export function withoutPreviousRelease(value: unknown, warn?: Warn): unknown {
  const source = table(value);
  if (!source) return value;
  const config = { ...source };
  withoutReplyBridge(config, warn);
  const old = table(config['profile']);
  if (!old) return config;
  const profile = { ...old };
  // The title source is read before the lines that show which model made the titles are dropped.
  withoutTitleModel(profile, warn);
  withoutSummaryConnection(profile, warn);
  withoutDispatcher(profile, warn);
  withoutRemovedLines(profile, warn);
  return { ...config, profile };
}
