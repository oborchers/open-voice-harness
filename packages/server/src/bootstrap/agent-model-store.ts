import { parseAgentModelPreferences } from '@ovh/core';
import type { AgentModelChoice, AgentModelPreference } from '@ovh/core/contracts';
import { readLayer, writeLayer } from '../platform/runtime';

export interface AgentModelStore {
  preference(agent: string): AgentModelPreference;
  /** What a task that names nothing should run with. */
  choice(agent: string): AgentModelChoice | undefined;
  save(agent: string, preference: AgentModelPreference): void;
}

/** The model and thinking level saved per agent. Read on each use, so a change needs no restart. */
export function agentModelStore(home: string): AgentModelStore {
  const path = `${home}/state/preferences/agent-models.toml`;
  const read = (): Record<string, AgentModelPreference> => {
    try {
      const stored = readLayer(path);
      return stored === undefined ? {} : parseAgentModelPreferences(stored).agents;
    } catch {
      console.warn('Ignoring unreadable saved agent models.');
      return {};
    }
  };
  const preference = (agent: string) => {
    const all = read();
    return Object.hasOwn(all, agent) ? all[agent]! : {};
  };
  return {
    preference,
    choice(agent) {
      const { model, effort } = preference(agent);
      if (!model && !effort) return;
      return { ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
    },
    save(agent, value) {
      const others = Object.entries(read()).filter(([name]) => name !== agent);
      const kept = Object.keys(value).length ? [[agent, value] as const] : [];
      writeLayer(path, { agents: Object.fromEntries([...others, ...kept]) });
    },
  };
}
