import type { JsonValue, TaskId } from './generated';

// The symbol is intentionally unavailable to callers. Only EffectGate constructs the permit.
declare const effectPermit: unique symbol;
export interface EffectPermit {
  readonly [effectPermit]: true;
}
export interface ToolEffect {
  handler(
    input: JsonValue,
    signal?: AbortSignal,
    context?: {
      approvalKey?: string | undefined;
      voiceCallId?: string | undefined;
      taskId?: TaskId | undefined;
    },
  ): Promise<JsonValue>;
  validate(input: JsonValue): boolean;
  source: string | ((input: JsonValue, result: JsonValue) => string);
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
}
