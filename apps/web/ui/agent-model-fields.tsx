import type { AgentModelEntry, AgentModelPreference, AgentOptions } from '@ovh/core/contracts';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { ApiError, type Api } from '../platform/api';
import { CatalogStatus } from './catalog-status';
import { effortLabel } from './effort-label';
import { ModelSearch } from './model-search';
import { SettingSelect } from './setting-select';
import { saveSetting, settingsQueries } from './settings-queries';

const agentDefault = 'Agent default';
/** The value of the default option. No agent offers a value with a space. */
const unset = 'agent default';

const quirks: Record<NonNullable<AgentModelEntry['quirk']>, string> = {
  'never-asks': 'This agent never asks for permission before it acts.',
  'own-mode': 'This agent asks for permission only if its own settings say so.',
  'changes-own-default':
    'A model chosen here can also become the default of your own sessions with this agent.',
};

/** One line for agents whose model cannot be chosen here. */
function fixed({ kind, fixedModel }: AgentModelEntry) {
  if (kind === 'fixed') return `Runs ${fixedModel}. The model is set in the configuration.`;
  if (kind === 'none') return 'This agent offers no choice of model or thinking.';
  return undefined;
}

export function AgentModelFields({ api, entry }: { api: Api; entry: AgentModelEntry }) {
  const line = fixed(entry);
  if (line) return <p className="text-sm text-muted">{line}</p>;
  return <Choice api={api} entry={entry} />;
}

function useSavedChoice(api: Api, agent: string) {
  const client = useQueryClient();
  const [state, setState] = useState<{ busy: boolean; problem?: string }>({ busy: false });
  const save = (preference: AgentModelPreference) => {
    setState({ busy: true });
    void saveSetting(client, settingsQueries.agentModels(api), () =>
      api.saveAgentModel({ agent, preference }),
    ).then(
      () => setState({ busy: false }),
      (error: unknown) =>
        setState({
          busy: false,
          problem:
            (error instanceof ApiError && error.reason) ||
            'Could not save. Check that OVH is running and try again.',
        }),
    );
  };
  return { ...state, save };
}

/** The options of the saved model. While they load, the last ones stay in place. */
function useOptions(api: Api, { name, preference }: AgentModelEntry) {
  const query = useQuery({
    ...settingsQueries.agentOptions(api, name, preference.model),
    placeholderData: keepPreviousData,
  });
  const loading = query.isFetching || query.isPlaceholderData;
  const listed = query.data?.status === 'listed' ? query.data : undefined;
  return {
    loading,
    failed: !loading && !listed,
    /** Why the read failed, where OVH knows it. */
    problem: loading ? undefined : query.data?.detail,
    models: listed?.models ?? [],
    efforts: listed?.efforts ?? [],
    /** The list that belongs to the saved model, once it is here. */
    current: loading ? undefined : listed,
    retry: () => void query.refetch(),
  };
}

/**
 * A model is saved without a level, so that no task ever meets a level its model lacks. The
 * level comes back once the new model's list shows that it has it.
 */
function useKeptEffort(
  current: AgentOptions | undefined,
  preference: AgentModelPreference,
  save: (preference: AgentModelPreference) => void,
) {
  const wanted = useRef<string>(undefined);
  useEffect(() => {
    const effort = wanted.current;
    if (!effort || !current) return;
    wanted.current = undefined;
    if (current.efforts.some(({ value }) => value === effort)) save({ ...preference, effort });
  }, [current]);
  return {
    keep() {
      wanted.current = preference.effort ?? wanted.current;
    },
    forget() {
      wanted.current = undefined;
    },
  };
}

function Choice({ api, entry }: { api: Api; entry: AgentModelEntry }) {
  const { preference } = entry;
  const saved = useSavedChoice(api, entry.name);
  const options = useOptions(api, entry);
  const level = useKeptEffort(options.current, preference, saved.save);
  const { model, modelName, effort } = preference;
  return (
    <div className="space-y-3">
      <ModelSearch
        value={model ?? ''}
        valueLabel={model ? (modelName ?? model) : agentDefault}
        options={[
          { value: '', name: agentDefault },
          ...(model && !options.models.some(({ value }) => value === model)
            ? [{ value: model, name: modelName ?? model }]
            : []),
          ...options.models,
        ]}
        change={({ value, name }) => {
          if (value === (model ?? '')) return;
          level.keep();
          saved.save(value ? { model: value, modelName: name } : {});
        }}
        loading={options.loading}
        disabled={saved.busy}
      />
      <Thinking
        effort={effort}
        efforts={options.efforts.map(({ value }) => value)}
        loading={options.loading}
        disabled={saved.busy}
        change={(next) => {
          level.forget();
          saved.save({
            ...(model ? { model, ...(modelName ? { modelName } : {}) } : {}),
            ...(next ? { effort: next } : {}),
          });
        }}
      />
      <p className="text-sm text-muted">Applies to the next task.</p>
      <Notes preference={preference} current={options.current} problem={saved.problem} />
      <CatalogStatus
        loading={options.loading}
        retry={options.retry}
        unavailable={options.failed}
        empty={options.models.length ? undefined : 'This agent lists no models.'}
      />
      {options.problem && <p className="text-sm text-warn">{options.problem}</p>}
      {entry.quirk && <p className="text-sm text-muted">{quirks[entry.quirk]}</p>}
    </div>
  );
}

function Thinking({
  effort,
  efforts,
  loading,
  disabled,
  change,
}: {
  effort: string | undefined;
  efforts: string[];
  loading: boolean;
  disabled: boolean;
  change: (effort: string | undefined) => void;
}) {
  const offered = effort && !efforts.includes(effort) ? [effort, ...efforts] : efforts;
  return (
    <SettingSelect
      label="Thinking"
      value={effort ?? unset}
      options={[
        { value: unset, label: agentDefault },
        ...offered.map((value) => ({ value, label: effortLabel(value) })),
      ]}
      change={(next) => change(next === unset ? undefined : next)}
      // A saved level can always be taken back, also while the list still loads.
      disabled={disabled || (!effort && (loading || !offered.length))}
    />
  );
}

/** Only what changes a decision: a failed save, or a saved value the agent no longer offers. */
function Notes({
  preference: { model, effort },
  current,
  problem,
}: {
  preference: AgentModelPreference;
  current: AgentOptions | undefined;
  problem: string | undefined;
}) {
  const gone = (saved: string | undefined, offered: AgentOptions['models']) =>
    saved !== undefined && !offered.some(({ value }) => value === saved);
  const missing = !current
    ? undefined
    : gone(model, current.models)
      ? 'This model'
      : gone(effort, current.efforts)
        ? 'This thinking level'
        : undefined;
  return (
    <>
      {problem && (
        <p role="alert" className="text-sm text-bad">
          {problem}
        </p>
      )}
      {missing && (
        <p role="status" className="text-sm text-warn">
          {missing} is no longer offered. Tasks for this agent fail until you choose another.
        </p>
      )}
    </>
  );
}
