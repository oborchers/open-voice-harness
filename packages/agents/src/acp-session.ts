import type {
  AcpOutputEntry,
  AcpSessionSettings,
  AgentLaunch,
  AgentResult,
  JsonValue,
} from '@ovh/core/contracts';
import { object, text } from './rpc';

type Fields = Record<string, JsonValue>;
type Capture = (entry: AcpOutputEntry) => void;

export class AcpStartupError extends Error {
  constructor(
    readonly code: NonNullable<AgentResult['rejectionCode']>,
    options?: ErrorOptions,
  ) {
    super(code, options);
  }
}

export function sessionSetup(input: AgentLaunch, capabilities: Fields, reference?: string) {
  const params = {
    cwd: input.sessionCwd ?? input.cwd,
    mcpServers: input.mcpServers,
    ...(input.session_meta ? { _meta: input.session_meta } : {}),
  };
  if (!reference) return { method: 'session/new', params };
  const method =
    capabilities['loadSession'] === true
      ? 'session/load'
      : object(capabilities['sessionCapabilities'])['resume']
        ? 'session/resume'
        : undefined;
  if (!method) throw new AcpStartupError('session_load_unavailable');
  return { method, params: { ...params, sessionId: reference } };
}

export class AcpSettings {
  private config: Fields[] | undefined;
  private modes: Fields = {};
  private models: Fields = {};
  constructor(
    private readonly send: (
      method: string,
      params: Fields,
      observe?: (value: JsonValue) => void,
    ) => Promise<JsonValue>,
    private readonly capture: Capture,
  ) {}
  update(update: Fields): void {
    if (update['sessionUpdate'] === 'config_option_update') {
      this.setOptions(update['configOptions']);
    } else if (update['sessionUpdate'] === 'current_mode_update') {
      this.modes['currentModeId'] = update['currentModeId'] ?? null;
    }
  }
  ready(created: Fields): void {
    this.setOptions(created['configOptions']);
    this.modes = object(created['modes']);
    this.models = object(created['models']);
    this.report();
  }
  async apply(settings: AcpSessionSettings | undefined): Promise<void> {
    if (settings?.model !== undefined) await this.selectCategory('model', settings.model);
    if (settings?.mode !== undefined) await this.selectCategory('mode', settings.mode);
    for (const [id, value] of Object.entries(settings?.options ?? {})) {
      const option = this.config?.find((item) => item['id'] === id);
      await this.selectOption(option, value);
    }
  }
  private setOptions(value: JsonValue | undefined): void {
    if (Array.isArray(value)) this.config = value.map(object);
  }
  private report(): void {
    this.capture({
      phase: 'setup',
      settings: {
        ...(this.config ? { configOptions: this.config } : {}),
        ...(Object.keys(this.modes).length ? { modes: this.modes } : {}),
        ...(Object.keys(this.models).length ? { models: this.models } : {}),
      },
    });
  }
  private async selectCategory(category: 'mode' | 'model', value: string): Promise<void> {
    const options = this.config?.filter((option) => option['category'] === category);
    if (options?.length) {
      await this.selectOption(options.length === 1 ? options[0] : undefined, value);
    } else if (category === 'mode') {
      await this.selectAdvertised(this.modes, 'Mode', value);
    } else {
      await this.selectAdvertised(this.models, 'Model', value);
    }
  }
  private async selectOption(option: Fields | undefined, value: string | boolean): Promise<void> {
    const id = text(option?.['id']);
    const type = option?.['type'];
    if (
      !id ||
      (type === 'select'
        ? !hasSelectValue(option?.['options'], value)
        : type !== 'boolean' || typeof value !== 'boolean')
    )
      throw new AcpStartupError('session_settings_unavailable');
    if (option?.['currentValue'] === value) return;
    await this.request(
      'session/set_config_option',
      { configId: id, value, ...(type === 'boolean' ? { type } : {}) },
      (result) => {
        this.setOptions(object(result)['configOptions']);
        this.report();
      },
    );
  }
  private async selectAdvertised(
    state: Fields,
    kind: 'Mode' | 'Model',
    value: string,
  ): Promise<void> {
    const listed = state[`available${kind}s`];
    const current = `current${kind}Id`;
    const field = `${kind.toLowerCase()}Id`;
    const identity = kind === 'Mode' ? 'id' : 'modelId';
    if (!Array.isArray(listed) || !listed.some((item) => object(item)[identity] === value))
      throw new AcpStartupError('session_settings_unavailable');
    if (state[current] === value) return;
    await this.request(`session/set_${kind.toLowerCase()}`, { [field]: value }, () => {
      state[current] = value;
      this.report();
    });
  }
  private async request(
    method: string,
    params: Fields,
    observe: (value: JsonValue) => void,
  ): Promise<void> {
    try {
      await this.send(method, params, observe);
    } catch (error) {
      throw new AcpStartupError('session_settings_failed', { cause: error });
    }
  }
}

function hasSelectValue(options: JsonValue | undefined, value: string | boolean): boolean {
  return (
    typeof value === 'string' &&
    Array.isArray(options) &&
    options.some((item) => {
      const option = object(item);
      const group = option['options'];
      return (
        option['value'] === value ||
        (Array.isArray(group) && group.some((nested) => object(nested)['value'] === value))
      );
    })
  );
}
