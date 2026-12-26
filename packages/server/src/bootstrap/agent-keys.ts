import { parseAgentKeyBindings } from '@ovh/core';
import {
  AgentKeyMissing,
  type AgentKeyBindings,
  type CapabilityChange,
  type RuntimeConfig,
} from '@ovh/core/contracts';
import { CapabilityConflict } from '../ingress/capabilities';
import type { SecretSlot } from '../ingress/provider-credentials';
import { rememberDiagnosticSecret } from '../platform/diagnostic-secrets';
import { digest, readLayer, writeLayer } from '../platform/runtime';
import { validateSecretName, type SecretOptions } from '../platform/secrets';
import { secretBinding } from './secrets';

type References = Readonly<Record<string, string>>;

/**
 * The keys of single agents. The profile and this settings state hold references only; a value is
 * read just before its process starts.
 */
export interface AgentKeys {
  /** What the settings added for this agent, apart from the profile. */
  added(agent: string): References;
  /** Undefined when the agent has no key at all. */
  resolve(agent: string, declared?: References): Promise<Record<string, string>> | undefined;
  /** Where the key of one variable lives. Saving or deleting it keeps the added list current. */
  slot(agent: string, variable: string, declared?: References): SecretSlot;
  /** Deletes what the settings added for a removed agent. */
  forget(agent: string): Promise<void>;
}

/** The home is part of every name, so that two installations never share an agent's key. */
export function agentKeyName(home: string, agent: string, variable: string): string {
  const owner = digest.hash(home);
  const readable = `agents/${agent}/${variable}/${owner}`;
  try {
    validateSecretName(readable);
    if (!agent.includes('/')) return readable;
  } catch {
    // Some agent names are no valid part of a secret name.
  }
  return `agents/${digest.hash(JSON.stringify([agent, variable]))}/${owner}`;
}

function addedStore(home: string) {
  const path = `${home}/state/preferences/agent-keys.toml`;
  const read = (): Record<string, References> => {
    try {
      const stored = readLayer(path);
      if (stored === undefined) return {};
      const bindings: AgentKeyBindings = parseAgentKeyBindings(stored);
      return bindings.agents;
    } catch {
      console.warn('Ignoring unreadable saved agent keys.');
      return {};
    }
  };
  return {
    of(agent: string): References {
      const all = read();
      return Object.hasOwn(all, agent) ? all[agent]! : {};
    },
    save(agent: string, references: References) {
      const others = Object.entries(read()).filter(([name]) => name !== agent);
      const kept = Object.keys(references).length ? [[agent, references] as const] : [];
      writeLayer(path, { agents: Object.fromEntries([...others, ...kept]) });
    },
  };
}

export function agentKeys(
  home: string,
  profile: () => RuntimeConfig['profile'],
  options: SecretOptions,
): AgentKeys {
  const added = addedStore(home);
  const bind = (reference: string) =>
    secretBinding(reference, profile().secret_store ?? 'bun', options);
  const set = (agent: string, variable: string, reference: string | undefined) => {
    const others = Object.entries(added.of(agent)).filter(([name]) => name !== variable);
    added.save(
      agent,
      Object.fromEntries<string>(reference ? [...others, [variable, reference] as const] : others),
    );
  };

  async function value(agent: string, variable: string, reference: string): Promise<string> {
    const slot = bind(reference);
    let found: string | undefined;
    try {
      found = await slot.open().get(slot.name);
    } catch {
      throw new AgentKeyMissing(`${variable} for ${agent} could not be read from its source.`);
    }
    if (!found)
      throw new AgentKeyMissing(
        slot.store === 'env'
          ? `${variable} for ${agent} comes from the server variable ${slot.name}, which is not set.`
          : `${variable} is not set for ${agent}. Enter it in Settings under Agents, ${agent}.`,
      );
    rememberDiagnosticSecret(found);
    return found;
  }

  function slot(agent: string, variable: string, declared?: References): SecretSlot {
    if (declared && Object.hasOwn(declared, variable)) return bind(declared[variable]!);
    const reference = `secret:${agentKeyName(home, agent, variable)}`;
    const own = bind(reference);
    return {
      ...own,
      open() {
        const store = own.open();
        return {
          get: (name) => store.get(name),
          async set(name, key) {
            await store.set(name, key);
            set(agent, variable, reference);
          },
          async remove(name) {
            const stored = await store.get(name);
            if (stored !== undefined) {
              if (!store.remove) throw new Error('This key store cannot delete keys');
              await store.remove(name);
            }
            set(agent, variable, undefined);
          },
        };
      },
    };
  }

  return {
    added: (agent) => added.of(agent),
    resolve(agent, declared) {
      const references = Object.entries({ ...added.of(agent), ...declared });
      if (!references.length) return;
      // One after the other, so that the message always names the first missing key.
      return (async () => {
        const values: Record<string, string> = {};
        for (const [variable, reference] of references)
          values[variable] = await value(agent, variable, reference);
        return values;
      })();
    },
    slot,
    async forget(agent) {
      for (const variable of Object.keys(added.of(agent))) {
        const key = slot(agent, variable);
        const store = key.open();
        await store.remove?.(key.name);
      }
    },
  };
}

const removed = (change: CapabilityChange) =>
  Object.entries(change.agents ?? {}).flatMap(([name, on]) => (on ? [] : [name]));

/**
 * Queued work of an agent still starts until the removal applies, and reads its keys then. So an
 * agent with a stored key is removed only while nothing runs.
 */
export function requireIdleForKeys(
  { keys, busy }: { keys: () => Pick<AgentKeys, 'added'>; busy: () => string | undefined },
  change: CapabilityChange,
): void {
  const reason = busy();
  if (!reason) return;
  const keyed = removed(change).find((name) => Object.keys(keys().added(name)).length);
  if (keyed)
    throw new CapabilityConflict(`${reason} Remove ${keyed} and its key when it has finished.`);
}

/** A removed agent leaves no key behind. */
export async function forgetRemoved(
  { keys }: { keys: () => Pick<AgentKeys, 'forget'> },
  change: CapabilityChange,
): Promise<void> {
  for (const name of removed(change)) {
    try {
      await keys().forget(name);
    } catch {
      throw new CapabilityConflict(
        `${name} was removed, but its stored key could not be deleted. Check the key store, then add ${name} again to remove the key.`,
      );
    }
  }
}
