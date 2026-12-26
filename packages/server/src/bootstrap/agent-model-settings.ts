import type {
  AgentModelChange,
  AgentModelEntry,
  AgentModelList,
  AgentOptions,
  AgentOptionsInput,
} from '@ovh/core/contracts';
import { AgentSetupMissing } from '@ovh/agents';
import { CapabilityConflict, type AgentModelControl } from '../ingress/capabilities';
import type { AgentModelStore } from './agent-model-store';

/** What one configured agent lets the settings choose. */
export interface AgentChoiceSource {
  kind: AgentModelEntry['kind'];
  fixedModel?: string;
  quirk?: AgentModelEntry['quirk'];
  options?: (
    model: string | undefined,
    abandoned: AbortSignal,
  ) => Promise<Pick<AgentOptions, 'models' | 'efforts'>>;
}

const noChoice = 'This agent offers no choice of model or thinking.';
const failed = (): AgentOptions => ({ status: 'failed', models: [], efforts: [] });

export function agentModelControl(
  store: AgentModelStore,
  agents: () => ReadonlyMap<string, AgentChoiceSource> | undefined,
): AgentModelControl {
  // One disposable agent process at a time, whoever asks.
  let queue: Promise<unknown> = Promise.resolve();
  const chooser = (name: string) => {
    const source = agents()?.get(name);
    if (source?.kind !== 'choice') throw new CapabilityConflict(noChoice);
    return source;
  };
  const list = (): AgentModelList => ({
    agents: [...(agents() ?? [])].map(([name, { kind, fixedModel, quirk }]) => ({
      name,
      kind,
      preference: kind === 'choice' ? store.preference(name) : {},
      ...(fixedModel ? { fixedModel } : {}),
      ...(quirk ? { quirk } : {}),
    })),
  });
  return {
    list,
    set({ agent, preference }: AgentModelChange) {
      chooser(agent);
      store.save(agent, preference);
      return list();
    },
    options({ agent, model }: AgentOptionsInput, abandoned: AbortSignal) {
      const source = chooser(agent);
      const read = queue.then(async (): Promise<AgentOptions> => {
        if (abandoned.aborted || !source.options) return failed();
        try {
          return { status: 'listed', ...(await source.options(model, abandoned)) };
        } catch (error) {
          return error instanceof AgentSetupMissing
            ? { ...failed(), detail: error.message }
            : failed();
        }
      });
      queue = read;
      return read;
    },
  };
}
