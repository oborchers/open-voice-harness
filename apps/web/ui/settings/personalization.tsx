import type { RuleFiles } from '@ovh/core/contracts';

const names = {
  'global-rule': 'Global rules',
  'project-rule': 'Project rules',
  skill: 'Skill',
} as const;

export function Personalization({ files }: { files: RuleFiles }) {
  if (!files.length) return <p className="text-sm text-muted">No rule files found.</p>;
  return (
    <ul className="divide-y divide-line rounded-xl border border-line">
      {files.map(({ path, kind, loaded }) => (
        <li key={JSON.stringify([kind, path])} className="space-y-1.5 px-4 py-3.5">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3">
            <span className="text-sm font-medium">{names[kind]}</span>
            <span className={loaded ? 'text-xs text-muted' : 'text-xs text-warn'}>
              {loaded ? 'Loaded' : 'Not loaded'}
            </span>
          </div>
          <code className="block text-xs break-all">{path}</code>
        </li>
      ))}
    </ul>
  );
}
