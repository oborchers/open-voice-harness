import type { resolveConfiguration } from './configuration';
import type { WorkspaceSettings } from './workspace-settings';

type Loaded = ReturnType<typeof resolveConfiguration>;
type Field = { value: unknown; source: string };
type Candidate = {
  loaded: Loaded;
  settings: WorkspaceSettings;
  language: { global: string | null; project?: string | null; folderProfile?: string };
};

function field(loaded: Loaded, path: string, value: unknown): Field {
  return { value, source: loaded.config.origins[path] ?? 'defaults' };
}

function leaves(loaded: Loaded, value: unknown, path = ''): [string, Field][] {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return [[path, field(loaded, path, value)]];
  return Object.entries(value).flatMap(([key, child]) =>
    leaves(loaded, child, path ? `${path}.${key}` : key),
  );
}

function fields({ loaded, language }: Candidate): Map<string, Field> {
  const { values } = loaded.config;
  const { profile } = values;
  const entries = new Map<string, Field>([
    ...leaves(loaded, values),
    ['state_path', field(loaded, 'state_path', loaded.statePath)],
    ['project_trust', { value: loaded.config.projectTrusted, source: 'global' }],
    ['profile.tools.enabled', field(loaded, 'profile.tools.enabled', profile.tools?.enabled)],
    ['profile.mcp_servers', field(loaded, 'profile.mcp_servers', profile.mcp_servers)],
    ...Object.entries(language).map(([scope, value]): [string, Field] => [
      `saved_language.${scope}`,
      { value, source: scope === 'folderProfile' ? 'browser-settings' : `${scope}-settings` },
    ]),
  ]);
  entries.delete('default_profile');
  return entries;
}

const alwaysShow = [
  'state_path',
  'trusted_folders',
  'project_trust',
  'auth.mode',
  'profile.language',
  'profile.live.adapter',
  'profile.tools.enabled',
  'profile.mcp_servers',
  'profile.approvals.mode',
];

function shown(path: string, value: unknown): string {
  if (value === undefined) {
    if (path === 'profile.tools.enabled') return 'Default tool policy';
    if (path === 'profile.mcp_servers') return 'All configured servers';
    return 'Unset';
  }
  if (
    alwaysShow.includes(path) ||
    path.startsWith('saved_language.') ||
    /^profile\.live\.adapters\.[^.]+\.(model|voice|transport|responsesModel|responsesEffort)$/.test(
      path,
    ) ||
    /^profile\.earcons$|^profile\.earcon_assets\./.test(path)
  )
    return JSON.stringify(value);
  if (/\.secrets\.|\.api_key$|\.token_env$/.test(path) && typeof value === 'string') {
    if (value.startsWith('secret:')) return 'Secret store reference';
    return 'Environment or configured reference';
  }
  // Other fields can contain commands, prompts, headers, URLs or credential references.
  return 'Configured';
}

function line(path: string, setting?: Field) {
  return `  ${JSON.stringify(path)}: ${shown(path, setting?.value)}${setting ? ` (${setting.source})` : ''}`;
}

function difference(selected: Map<string, Field>, other: Map<string, Field>): string[] {
  const keys = new Set([...selected.keys(), ...other.keys()]);
  return [...keys].flatMap((key) => {
    const a = selected.get(key);
    const b = other.get(key);
    if (JSON.stringify(a) === JSON.stringify(b)) return [];
    const hiddenChange =
      shown(key, a?.value) === shown(key, b?.value) &&
      JSON.stringify(a?.value) !== JSON.stringify(b?.value);
    const change = hiddenChange ? '; value differs' : '';
    return [
      `${line(key, b)} [selected: ${shown(key, a?.value)}${a ? ` from ${a.source}` : ''}${change}]`,
    ];
  });
}

export function describeTransition({
  suggested,
  selected,
  alternatives,
}: {
  suggested: string;
  selected: Candidate;
  alternatives: { name: string; candidate?: Candidate }[];
}): string {
  const { loaded, settings } = selected;
  const values = fields(selected);
  const extra = [...values].filter(
    ([key, { source }]) => source !== 'defaults' && !alwaysShow.includes(key),
  );
  const lines = [
    `Working folder: ${JSON.stringify(loaded.cwd)}`,
    `Suggested from the previous start: ${JSON.stringify(suggested)}`,
    `To keep for this folder: ${JSON.stringify(settings.source)}`,
    ...alwaysShow.map((key) => line(key, values.get(key))),
    ...extra.map(([key, value]) => line(key, value)),
    `  Saved browser groups: ${Object.keys(settings.browser).join(', ') || 'none'}`,
  ];
  for (const { name, candidate: other } of alternatives) {
    const differences = other ? difference(values, fields(other)) : [];
    lines.push(
      `To leave in its original files: ${JSON.stringify(name)}`,
      ...(other
        ? differences.length
          ? differences
          : ['  Same effective values and sources.']
        : ['  Could not resolve this configuration.']),
    );
  }
  return [
    ...lines,
    'To choose another configuration, run preview with --profile <name>.',
    `To apply from the same folder and with the same --home, run ovh migrate apply ${settings.plan}`,
  ].join('\n');
}
