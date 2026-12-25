import type { Store } from '@ovh/core';
import type { LiveConnect, LiveTool, LiveToolUpdate, SessionId } from '@ovh/core/contracts';
import { digest } from '../platform/runtime';

export interface ToolOfferObserver {
  /** A provider connection opens with these declarations. */
  opened(input: LiveConnect): void;
  /** The offer of the running connection changed. */
  changed(before: LiveTool[], after: LiveTool[], status: LiveToolUpdate | 'rejected'): void;
}

const names = (tools: LiveTool[]) => tools.map(({ name }) => name);

/**
 * Records what the model was offered. Names, sizes and a digest only: descriptions, schemas,
 * instructions and arguments stay out of the log.
 */
export function toolOfferRecord(store: Store, sessionId: SessionId): ToolOfferObserver {
  return {
    opened({ providerGen, tools = [], hostedTools = [], instructions, backendInstructions }) {
      store.recordEvent(sessionId, 'provider.tools', {
        providerGen,
        tools: [...names(tools), ...hostedTools.map(({ type }) => type)],
        bytes: new TextEncoder().encode(JSON.stringify([...tools, ...hostedTools])).length,
        instructionsHash: digest.hash(instructions),
        ...(backendInstructions
          ? { backendInstructionsHash: digest.hash(backendInstructions) }
          : {}),
      });
    },
    changed(before, after, status) {
      const old = new Set(names(before));
      const current = new Set(names(after));
      store.recordEvent(sessionId, 'provider.tools', {
        added: names(after).filter((name) => !old.has(name)),
        removed: names(before).filter((name) => !current.has(name)),
        status,
      });
    },
  };
}
