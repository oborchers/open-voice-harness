import { useState } from 'react';
import type { InstructionSnapshot } from '@ovh/core/contracts';
import type { Api } from '../../platform/api';
import { Button } from '../button';
import { LoadResult, useLoaded } from './loaded';

type Level = InstructionSnapshot['levels'][number];

function RuleLevel({ level: { kind, folder, file, shadowed } }: { level: Level }) {
  return (
    <li className="space-y-2 px-4 py-3.5">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <h4 className="text-sm font-medium">
          {kind === 'global-rule' ? 'Global rules' : 'Trusted project rules'}
        </h4>
        <code className="min-w-0 text-xs break-all text-muted">{folder}</code>
      </div>
      {file ? (
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <code className="min-w-0 text-xs break-all">{file.path}</code>
          {file.loaded ? (
            <span className="text-xs text-muted">Loaded</span>
          ) : (
            <span className="text-xs text-warn">Selected, could not read</span>
          )}
        </div>
      ) : (
        <p className="text-xs text-muted">No rule file found</p>
      )}
      {!!shadowed.length && (
        <div className="space-y-1 text-xs text-muted">
          <p>Skipped because the selected file takes priority</p>
          <ul className="space-y-1">
            {shadowed.map((path) => (
              <li key={path}>
                <code className="break-all">{path}</code>
              </li>
            ))}
          </ul>
        </div>
      )}
    </li>
  );
}

function RuleSnapshot({
  title,
  snapshot: { loadedAt, levels },
  call = false,
}: {
  title: string;
  snapshot: InstructionSnapshot;
  call?: boolean;
}) {
  return (
    <section className="space-y-2">
      <h3 className="font-medium">{title}</h3>
      <p className="text-xs text-muted">
        {call
          ? 'Text sent directly to this call follows its rules.'
          : 'New text requests and built-in agent tasks also use these rules.'}
      </p>
      <p className="text-xs text-muted">
        {levels.some(({ file }) => file?.loaded) ? 'Loaded at' : 'Checked at'}{' '}
        <time dateTime={loadedAt}>
          {new Date(loadedAt).toLocaleString(undefined, {
            dateStyle: 'medium',
            timeStyle: 'medium',
          })}
        </time>
      </p>
      <ul className="divide-y divide-line rounded-xl border border-line">
        {levels.map((level) => (
          <RuleLevel key={JSON.stringify([level.kind, level.folder])} level={level} />
        ))}
      </ul>
    </section>
  );
}

export function Personalization({
  api,
  calling,
  signIn,
}: {
  api: Api;
  calling: boolean;
  signIn: string;
}) {
  const state = useLoaded(() => api.instructions(), true, String(calling));
  const [feedback, setFeedback] = useState<'idle' | 'busy' | 'success' | 'failed'>('idle');
  async function reload() {
    if (feedback === 'busy') return;
    setFeedback('busy');
    try {
      state.replace(await api.reloadInstructions());
      setFeedback('success');
    } catch {
      setFeedback('failed');
    }
  }
  return (
    <LoadResult state={state} signIn={signIn}>
      {({ active, next, projectTrusted, skills }) => (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <Button
              aria-disabled={feedback === 'busy'}
              className="aria-disabled:cursor-default aria-disabled:opacity-50"
              onClick={() => void reload()}
            >
              Reload rules
            </Button>
            <p role="status" className="text-sm text-muted">
              {feedback === 'busy' && 'Reloading rules…'}
              {feedback === 'success' && 'Rules reloaded'}
            </p>
          </div>
          {feedback === 'failed' && (
            <p role="alert" className="text-sm text-bad">
              Rules could not be reloaded. Try again.
            </p>
          )}
          <RuleSnapshot title="Next call" snapshot={next} />
          {active && <RuleSnapshot title="Active call" snapshot={active} call />}
          {!projectTrusted && (
            <p className="text-sm text-muted">
              This folder is untrusted. Its project rules are skipped.
            </p>
          )}
          {!!skills.length && (
            <section className="space-y-2">
              <h3 className="font-medium">Available skills</h3>
              <ul className="divide-y divide-line rounded-xl border border-line">
                {skills.map(({ path }) => (
                  <li key={path} className="px-4 py-3">
                    <code className="block text-xs break-all">{path}</code>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </LoadResult>
  );
}
