import type { Store } from '@ovh/core';
import { liveProviderHostedTools } from '@ovh/live';
import type { LiveConnect, LiveTool, LiveToolUpdate, SessionId } from '@ovh/core/contracts';
import { digest } from '../platform/runtime';

export interface ToolOfferObserver {
  /** A provider connection opens with these declarations. */
  opened(input: LiveConnect, adapterId: string): void;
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
    opened(input, adapterId) {
      const { providerGen, tools = [], instructions, backendInstructions } = input;
      // Hosted tools come from the caller and from the provider settings of the adapter.
      const hosted = [
        ...(input.hostedTools ?? []),
        ...liveProviderHostedTools(adapterId, input.options),
      ];
      store.recordEvent(sessionId, 'provider.tools', {
        providerGen,
        tools: [...names(tools), ...hosted.map(({ type }) => type)],
        bytes: new TextEncoder().encode(JSON.stringify([...tools, ...hosted])).length,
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
