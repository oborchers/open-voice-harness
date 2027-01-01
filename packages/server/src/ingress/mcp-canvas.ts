import { Conflict } from '@ovh/core';
import { InputError } from '@ovh/core/contracts';
import { runCanvas, type CanvasDesk } from './canvas-api';
import { reply } from './mcp-artifacts';
import { object } from './mcp-task';

/** A command that the canvas refuses comes back as a tool result, so that the agent reads why. */
export function callCanvasTool(
  desk: CanvasDesk,
  params: Record<string, unknown>,
  { author, key }: { author: { principal: string; name: string }; key: string },
): Record<string, unknown> {
  try {
    const source = { ...author, user: false };
    return reply(runCanvas(desk, source, object(params['arguments']), key));
  } catch (error) {
    // A used retry key reads like any other refusal, not like a fault of the protocol.
    if (error instanceof InputError || error instanceof Conflict)
      return reply({ error: error.message }, true);
    throw error;
  }
}
