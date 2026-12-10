import type { ExternalEnvelope, JsonValue, ToolInvoker } from '@ovh/core/contracts';

/** No effectful tools are installed by the runtime contract increment. */
export class EmptyTools implements ToolInvoker {
  invoke(_name: string, _input: JsonValue): ExternalEnvelope {
    throw new Error('Tool is unavailable');
  }
}
