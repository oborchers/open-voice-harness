import { Conflict } from '@ovh/core';
import { InputError } from '@ovh/core/contracts';
import { runCanvas, type CanvasDesk } from './canvas-api';
import { reply } from './mcp-artifacts';
import { object } from './mcp-task';

/** A command that the canvas refuses comes back as a tool result, so that the agent reads why. */
export function callCanvasTool(
  desk: CanvasDesk,
  params: Record<string, unknown>,
  context: {
    author: { principal: string; name: string };
    key: string;
    rejected?(error: unknown): void;
  },
): Record<string, unknown> {
  try {
    const source = { ...context.author, user: false };
    return reply(runCanvas(desk, source, object(params['arguments']), context.key));
  } catch (error) {
    context.rejected?.(error);
    // A used retry key reads like any other refusal, not like a fault of the protocol.
    if (error instanceof InputError || error instanceof Conflict)
      return reply({ error: error.message }, true);
    throw error;
  }
}
