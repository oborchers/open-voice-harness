import type { JsonValue } from './generated';
import type { ToolHandler } from './tools';

// The symbol is intentionally unavailable to callers. Only EffectGate constructs the permit.
declare const effectPermit: unique symbol;
export interface EffectPermit {
  readonly [effectPermit]: true;
}
export interface ToolEffect {
  handler: ToolHandler;
  validate(input: JsonValue): boolean;
  /** Which field of rejected input breaks which rule. */
  explain?(input: JsonValue): string;
  source: string | ((input: JsonValue, result: JsonValue, dispatchSource?: string) => string);
  target?: (input: JsonValue) => { name: string; input: JsonValue; approvalKey?: string };
}
/** Raw handlers require the gate's permit even when the registry is available for registration. */
export interface EffectExecutor {
  lookup(
    permit: EffectPermit,
    name: string,
    model?: boolean,
    task?: boolean,
  ): ToolEffect | undefined;
  /** The answer to a name that no tool has: nothing was sent, why, and what to do next. */
  unknownTool?(): JsonValue;
}
