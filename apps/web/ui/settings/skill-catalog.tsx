import type { NativeSkillSource, SkillSnapshot } from '@ovh/core/contracts';

export const nativeLabels: Record<NativeSkillSource, string> = {
  pi: 'Pi',
  codex: 'Codex',
  opencode: 'OpenCode',
  claude: 'Claude Code',
};

type Entry = SkillSnapshot['entries'][number];
type Root = SkillSnapshot['roots'][number];

function rootLabel(root: Root) {
  if (root.native) return nativeLabels[root.native];
  return root.kind === 'explicit' ? 'Additional directory' : 'Standard source';
}

export function SkillRoots({ roots }: { roots: Root[] }) {
  return (
    <ul className="divide-y divide-line rounded-xl border border-line">
      {roots.map((root, index) => (
        <li key={JSON.stringify([root.path, root.native, index])} className="space-y-1 px-4 py-3">
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
            <span>
              {root.scope === 'project'
                ? 'Trusted project'
                : root.kind === 'explicit'
                  ? 'Additional directory'
                  : 'Shared'}
            </span>
            {root.native && <span>{nativeLabels[root.native]}</span>}
            {root.status === 'ready' && <span className="text-muted">Scanned</span>}
            {root.status === 'missing' && (
              <span className={root.kind === 'explicit' ? 'text-warn' : 'text-muted'}>
                Directory not found
              </span>
            )}
            {root.status === 'error' && (
              <span className="text-warn">Some files could not be read</span>
            )}
          </div>
          <code className="block text-xs break-all">{root.path}</code>
          {!!root.diagnostics.length && (
            <ul className="space-y-1 text-xs break-all text-warn">
              {root.diagnostics.map((message, item) => (
                <li key={JSON.stringify([message, item])}>{message}</li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ul>
  );
}

function SkillEntry({ entry, root }: { entry: Entry; root: Root }) {
  const { status, description, installedPath, resolvedPath, linked } = entry;
  return (
    <li className="space-y-1">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs">
        <span className={status === 'selected' ? 'font-medium text-ink' : 'text-muted'}>
          {status === 'selected'
            ? 'Selected'
            : status === 'shadowed'
              ? 'Lower priority'
              : 'Excluded by skill filter'}
        </span>
        <span className="text-muted">{rootLabel(root)}</span>
      </div>
      <p className="text-sm break-words">{description}</p>
      <code className="block text-xs break-all text-muted">{installedPath}</code>
      {linked && (
        <p className="text-xs text-muted">
          Reads from <code className="break-all">{resolvedPath}</code>
        </p>
      )}
    </li>
  );
}

function CatalogEntries({ entries, roots }: SkillSnapshot) {
  const groups = new Map<string, Entry[]>();
  for (const entry of entries) {
    const group = groups.get(entry.name) ?? [];
    if (entry.status === 'selected') group.unshift(entry);
    else group.push(entry);
    groups.set(entry.name, group);
  }
  if (!groups.size)
    return <p className="text-sm text-muted">No skills found in the selected directories.</p>;
  return (
    <ul className="divide-y divide-line rounded-xl border border-line">
      {[...groups].map(([name, choices]) => (
        <li key={name} className="space-y-2 px-4 py-3.5">
          <h4 className="text-sm font-medium break-all">{name}</h4>
          <ul className="space-y-3">
            {choices.map((entry) => (
              <SkillEntry key={entry.resolvedPath} entry={entry} root={roots[entry.root]!} />
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

function CatalogTime({ loadedAt }: { loadedAt: string }) {
  return (
    <p className="text-xs text-muted">
      Last scanned{' '}
      <time dateTime={loadedAt}>
        {new Date(loadedAt).toLocaleString(undefined, {
          dateStyle: 'medium',
          timeStyle: 'medium',
        })}
      </time>
    </p>
  );
}

export function SkillCatalog({
  next,
  active,
}: {
  next: SkillSnapshot;
  active: SkillSnapshot | null;
}) {
  return (
    <>
      <section className="space-y-2">
        <h3 className="font-medium">Skills for the next call</h3>
        <CatalogTime loadedAt={next.loadedAt} />
        <p className="text-xs text-muted">
          The list shows descriptions from the last scan. The skill tool reads the selected file on
          request.
        </p>
        <CatalogEntries {...next} />
      </section>
      {active && (
        <details className="space-y-2">
          <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-accent">
            Skills for the active call
          </summary>
          <CatalogTime loadedAt={active.loadedAt} />
          <CatalogEntries {...active} />
        </details>
      )}
    </>
  );
}
