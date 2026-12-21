import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  NativeSkillSource,
  SkillSettings,
  SkillSettingsInput,
  SkillSourceSelection,
} from '@ovh/core/contracts';
import { ApiError, type Api } from '../../platform/api';
import { Button } from '../button';
import { LoadResult } from './loaded';
import { useDraft } from '../settings-draft';
import { saveSetting, settingsQueries } from '../settings-queries';
import { nativeLabels, SkillCatalog, SkillRoots } from './skill-catalog';

const nativeSources = Object.keys(nativeLabels) as NativeSkillSource[];
type Scope = SkillSettingsInput['scope'];
type Save = (input: SkillSettingsInput) => Promise<boolean>;
type Draft = Pick<SkillSettingsInput, 'skill_sources' | 'skill_paths'>;

const control =
  'min-h-11 rounded-xl border border-line bg-raise px-3 text-sm focus-visible:outline-2 focus-visible:outline-accent';
const busyStyle = 'aria-disabled:cursor-default aria-disabled:opacity-50';

function originLabel(origin: string) {
  switch (origin) {
    case 'defaults':
      return 'defaults';
    case 'global-settings':
      return 'shared settings';
    case 'folder-settings':
      return 'working folder settings';
    case 'imported-profile':
      return 'the imported configuration';
    case 'project-settings':
      return 'trusted folder settings';
    case 'global':
      return 'shared configuration';
    case 'project':
      return 'trusted folder configuration';
    default: {
      if (origin.startsWith('profile:global:')) return 'shared profile';
      if (origin.startsWith('profile:project:')) return 'trusted folder profile';
      return origin;
    }
  }
}

function SelectionInUse({
  selection,
  roots,
}: {
  selection: SkillSourceSelection;
  roots: SkillSettings['next']['roots'];
}) {
  const { skill_sources, skill_paths } = selection;
  const optional = roots.filter(({ kind, status }) => kind !== 'standard' && status !== 'disabled');
  return (
    <div className="space-y-2 text-sm text-muted">
      <p>
        Native sources in use from {originLabel(skill_sources.origin)}{' '}
        <span className="font-medium text-ink">
          ({skill_sources.value.map((source) => nativeLabels[source]).join(', ') || 'none'})
        </span>
      </p>
      <p>
        Additional directories in use from {originLabel(skill_paths.origin)}{' '}
        <span className="font-medium text-ink">({skill_paths.value.length})</span>
      </p>
      {!!optional.length && (
        <details
          open={optional.some(
            ({ status, kind }) =>
              status === 'error' || (kind === 'explicit' && status === 'missing'),
          )}
        >
          <summary className="min-h-11 cursor-pointer py-3 focus-visible:outline-2 focus-visible:outline-accent">
            Show optional and additional directories in use
          </summary>
          <SkillRoots roots={optional} />
        </details>
      )}
    </div>
  );
}

function AdditionalDirectories({
  paths,
  change,
}: {
  paths: string[];
  change: (paths: string[]) => void;
}) {
  const [directory, setDirectory] = useState('');
  const trimmed = directory.trim();
  function add() {
    if (!trimmed || paths.includes(trimmed)) return;
    change([...paths, trimmed]);
    setDirectory('');
  }
  return (
    <div className="space-y-2">
      <h4 className="text-sm font-medium">Additional directories</h4>
      {paths.length ? (
        <ul className="divide-y divide-line border-y border-line">
          {paths.map((path) => (
            <li key={path} className="flex items-center justify-between gap-2 py-1">
              <code className="min-w-0 text-xs break-all">{path}</code>
              <Button
                variant="ghost"
                aria-label={`Remove ${path}`}
                onClick={() => change(paths.filter((value) => value !== path))}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted">No additional directories selected.</p>
      )}
      <label className="block space-y-1">
        <span className="block text-xs text-muted">Additional skill directory</span>
        <input
          className={`${control} w-full`}
          type="text"
          value={directory}
          aria-describedby="skill-directory-format"
          autoComplete="off"
          onChange={(event) => setDirectory(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) add();
          }}
        />
      </label>
      <p id="skill-directory-format" className="text-xs text-muted">
        Use an absolute path or start with ~/.
      </p>
      <Button disabled={!trimmed || paths.includes(trimmed)} onClick={add}>
        Add directory
      </Button>
    </div>
  );
}

function NativeSources({
  native,
  change,
}: {
  native: NativeSkillSource[];
  change: (native: NativeSkillSource[]) => void;
}) {
  return (
    <fieldset>
      <legend className="text-sm font-medium">Optional native sources</legend>
      <div className="flex flex-wrap gap-x-4">
        {nativeSources.map((source) => (
          <label key={source} className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="size-4 accent-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              checked={native.includes(source)}
              onChange={(event) => {
                const checked = event.currentTarget.checked;
                change(
                  nativeSources.filter((entry) =>
                    entry === source ? checked : native.includes(entry),
                  ),
                );
              }}
            />
            {nativeLabels[source]}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Whether this scope holds a choice, and whether another scope outranks it. */
function precedence(scope: Scope, choices: SkillSourceSelection, effective: SkillSourceSelection) {
  const origin = `${scope}-settings`;
  return {
    overridden: choices.skill_sources.origin === origin || choices.skill_paths.origin === origin,
    hidden:
      choices.skill_sources.origin !== effective.skill_sources.origin ||
      choices.skill_paths.origin !== effective.skill_paths.origin,
  };
}

function SelectionEditor({
  scope,
  choices,
  effective,
  feedback,
  busy,
  save,
}: {
  feedback: Feedback;
  scope: Scope;
  choices: SkillSourceSelection;
  effective: SkillSourceSelection;
  busy: boolean;
  save: Save;
}) {
  const draft = useDraft({
    skill_sources: choices.skill_sources.value,
    skill_paths: choices.skill_paths.value,
  });
  const { skill_sources: native, skill_paths: paths } = draft.value;
  const { overridden, hidden } = precedence(scope, choices, effective);
  const nativeChanged =
    native.length !== choices.skill_sources.value.length ||
    native.some((source) => !choices.skill_sources.value.includes(source));
  const pathsChanged = JSON.stringify(paths) !== JSON.stringify(choices.skill_paths.value);
  const changed = nativeChanged || pathsChanged;
  const submit = async (input: Draft) => {
    if (busy) return;
    if (await save({ scope, ...input })) draft.reset();
  };
  return (
    <div className="space-y-3">
      {hidden && (
        <p className="text-xs text-muted">
          These choices belong to the selected scope. A different setting takes priority here.
        </p>
      )}
      <fieldset disabled={busy} className="min-w-0 space-y-3">
        <NativeSources
          native={native}
          change={(skill_sources) => draft.change({ skill_sources })}
        />
        <AdditionalDirectories
          paths={paths}
          change={(skill_paths) => draft.change({ skill_paths })}
        />
      </fieldset>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          aria-disabled={!changed || busy}
          className={busyStyle}
          onClick={() =>
            changed &&
            void submit({
              ...(nativeChanged && { skill_sources: native }),
              ...(pathsChanged && { skill_paths: paths }),
            })
          }
        >
          Save skill sources
        </Button>
        {overridden && (
          <Button
            variant="ghost"
            aria-disabled={busy}
            className={busyStyle}
            onClick={() => void submit({ skill_sources: null, skill_paths: null })}
          >
            Use inherited sources
          </Button>
        )}
      </div>
      <SkillFeedback feedback={feedback} />
    </div>
  );
}

function SkillSourceView({
  settings,
  busy,
  save,
  feedback,
}: {
  settings: SkillSettings;
  busy: boolean;
  save: Save;
  feedback: Feedback;
}) {
  const [scope, setScope] = useState<Scope>('global');
  const currentScope = settings[scope] ? scope : 'global';
  return (
    <>
      <p className="text-sm text-muted">
        {settings.projectTrusted
          ? 'Project sources come from this trusted folder and its trusted project levels.'
          : 'This folder is untrusted. Its automatic project sources are skipped.'}{' '}
        Selecting skill directories does not grant project trust.
      </p>
      <section className="space-y-2">
        <h3 className="font-medium">Standard sources</h3>
        <p className="text-xs text-muted">
          OVH and shared skill directories are scanned automatically.
        </p>
        <SkillRoots roots={settings.next.roots.filter(({ kind }) => kind === 'standard')} />
      </section>
      <section className="space-y-4">
        <label className="block space-y-1">
          <span className="block text-xs text-muted">Skill source scope</span>
          <select
            className={control}
            value={currentScope}
            disabled={busy}
            onChange={(event) => setScope(event.currentTarget.value as Scope)}
          >
            <option value="global">Shared settings</option>
            {settings.folder && <option value="folder">This imported folder</option>}
            {settings.project && <option value="project">This trusted folder</option>}
          </select>
        </label>
        <SelectionEditor
          key={currentScope}
          scope={currentScope}
          choices={settings[currentScope]!}
          effective={settings.selection}
          busy={busy}
          save={save}
          feedback={feedback}
        />
        <SelectionInUse selection={settings.selection} roots={settings.next.roots} />
      </section>
      <SkillCatalog next={settings.next} active={settings.active} />
    </>
  );
}

type Feedback =
  | { status: 'idle' }
  | { status: 'busy' | 'done' | 'failed'; message: string; action: 'save' | 'reload' };

function SkillFeedback({ feedback }: { feedback: Feedback }) {
  return feedback.status === 'failed' ? (
    <p role="alert" className="text-sm text-bad">
      {feedback.message}
    </p>
  ) : (
    <p role="status" className="text-sm text-muted">
      {feedback.status !== 'idle' && feedback.message}
    </p>
  );
}

export function SkillSources({ api, signIn }: { api: Api; signIn: string }) {
  const client = useQueryClient();
  const query = settingsQueries.skills(api);
  const state = useQuery(query);
  const [feedback, setFeedback] = useState<Feedback>({ status: 'idle' });
  const busy = feedback.status === 'busy';
  const saveFeedback = feedback.status !== 'idle' && feedback.action === 'save';

  async function update(input?: SkillSettingsInput) {
    if (busy) return false;
    const action = input ? 'save' : 'reload';
    setFeedback({
      action,
      status: 'busy',
      message: input ? 'Saving skill sources…' : 'Reloading skills…',
    });
    try {
      await saveSetting(client, query, () =>
        input ? api.saveSkillSettings(input) : api.reloadSkills(),
      );
      setFeedback({
        action,
        status: 'done',
        message: input ? 'Skill sources saved' : 'Skills reloaded',
      });
      return true;
    } catch (error) {
      const problem =
        error instanceof ApiError && error.status === 400 ? ` ${error.message}` : ' Try again.';
      setFeedback({
        action,
        status: 'failed',
        message: `${input ? 'Skill sources could not be saved.' : 'Skills could not be reloaded.'}${problem}`,
      });
      return false;
    }
  }

  return (
    <section className="space-y-4 border-t border-line pt-5">
      <h2 className="text-base font-semibold">Skill sources</h2>
      <p className="text-sm text-muted">
        The next call uses the latest scan. New requests to a separate text model or built-in agent
        also use it. The active call keeps its selection. Skill files stay on the server.
      </p>
      <LoadResult state={state} signIn={signIn}>
        {(settings) => (
          <>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <Button aria-disabled={busy} className={busyStyle} onClick={() => void update()}>
                Reload skills
              </Button>
              <SkillFeedback feedback={saveFeedback ? { status: 'idle' } : feedback} />
            </div>
            <SkillSourceView
              settings={settings}
              busy={busy}
              save={update}
              feedback={saveFeedback ? feedback : { status: 'idle' }}
            />
          </>
        )}
      </LoadResult>
    </section>
  );
}
