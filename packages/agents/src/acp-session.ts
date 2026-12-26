import type {
  AcpOutputEntry,
  AcpSessionSettings,
  AgentLaunch,
  AgentModelChoice,
  AgentRejectionDetail,
  AgentResult,
  AgentRunSettings,
  JsonValue,
} from '@ovh/core/contracts';
import { matchChoice, type Offered } from './model-match';
import { AcpRemoteError, object, text } from './rpc';

type Fields = Record<string, JsonValue>;
type Capture = (entry: AcpOutputEntry) => void;
type Setting = AgentRejectionDetail['setting'];
interface Chosen {
  setting: Setting;
  requested: string;
  value: string;
  /** Saved in the settings rather than named by the task. */
  saved?: boolean;
}
/** What an agent offers, read from a session that gets no prompt. */
export interface AcpOptions {
  models: Offered[];
  efforts: Offered[];
}

/** Where adapters without the thought_level category keep their reasoning effort. */
const effortOptions = ['effort', 'thinking_effort', 'reasoning_effort'];
const notReported = 'not reported';
/** A list this short may still be loading, as with Goose on its first start. */
const shortList = 20;
const listWaitMs = 3000;

export class AcpStartupError extends Error {
  constructor(
    readonly code: NonNullable<AgentResult['rejectionCode']>,
    options?: ErrorOptions,
    readonly detail?: AgentRejectionDetail,
  ) {
    super(code, options);
  }
}

/** Goose opens no session before it knows a provider and a model, whatever key it has. */
export class AgentSetupMissing extends Error {
  constructor(options?: ErrorOptions) {
    super(
      'Goose needs a provider and a model. Run “goose configure” on the computer that runs Open ' +
        'Voice Harness, or set GOOSE_PROVIDER and GOOSE_MODEL for this agent in the profile.',
      options,
    );
  }
}

/** Names a refused new session where the agent's error says what is missing. */
export function sessionRefused(error: unknown): unknown {
  const missing =
    error instanceof AcpRemoteError && /\bGOOSE_(PROVIDER|MODEL)\b/.test(error.message);
  return missing ? new AgentSetupMissing({ cause: error }) : error;
}

export const initializeParams = {
  protocolVersion: 1,
  clientCapabilities: { elicitation: { form: {} } },
  clientInfo: { name: 'ovh', version: '0.1' },
};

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
  private updated: (() => void) | undefined;
  constructor(
    private readonly send: (
      method: string,
      params: Fields,
      observe?: (value: JsonValue) => void,
    ) => Promise<JsonValue>,
    private readonly capture: Capture,
    private readonly after: (ms: number, run: () => void) => () => void,
  ) {}
  update(update: Fields): void {
    if (update['sessionUpdate'] === 'config_option_update') {
      this.setOptions(update['configOptions']);
      this.updated?.();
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
  /**
   * The task's choice wins over the saved one, and that over the profile. The model comes first:
   * effort levels depend on it.
   */
  async apply(
    settings: AcpSessionSettings | undefined,
    choice?: AgentModelChoice,
    saved?: AgentModelChoice,
  ): Promise<void> {
    const model = await this.applyModel(settings?.model, choice, saved);
    if (settings?.mode !== undefined) await this.selectCategory('mode', settings.mode);
    await this.applyOptions(settings?.options, { ...saved, ...choice });
    const effort = await this.applyEffort(choice, saved);
    // Another setting can reset a named one, as a provider does with its model.
    for (const chosen of [model, effort]) if (chosen) this.confirm(chosen);
  }
  private async applyModel(
    configured: string | undefined,
    choice: AgentModelChoice | undefined,
    saved: AgentModelChoice | undefined,
  ): Promise<Chosen | undefined> {
    if (choice?.model !== undefined) return this.choose('model', choice.model);
    if (saved?.model !== undefined) return this.keep('model', saved.model);
    if (configured !== undefined) await this.selectCategory('model', configured);
  }
  private async applyEffort(
    choice: AgentModelChoice | undefined,
    saved: AgentModelChoice | undefined,
  ): Promise<Chosen | undefined> {
    if (choice?.effort !== undefined) return this.choose('effort', choice.effort);
    // A task that names another model keeps the saved level only where that model has it.
    if (saved?.effort !== undefined)
      return this.keep('effort', saved.effort, choice?.model !== undefined);
  }
  /** The offered models, and the thinking levels of the given model or else of the current one. */
  async options(model?: string): Promise<AcpOptions> {
    if (this.offered('model').length <= shortList) await this.reloadModels();
    if (model !== undefined && this.offers('model', model)) await this.set('model', model);
    return { models: this.offered('model'), efforts: this.offered('effort') };
  }
  private offers(setting: Setting, value: string): boolean {
    return this.offered(setting).some((offered) => offered.value === value);
  }
  /** A saved value is an ID from the agent's list: it is used as it is, or the task fails. */
  private async keep(
    setting: Setting,
    value: string,
    optional = false,
  ): Promise<Chosen | undefined> {
    if (setting === 'model' && !this.offers(setting, value)) {
      if (this.offered(setting).length <= shortList) await this.reloadModels();
    }
    if (!this.offers(setting, value)) {
      if (optional) return;
      const total = this.offered(setting).length;
      const reason = total ? 'unavailable' : 'unsupported';
      throw rejected(setting, value, reason, { candidates: [], total, saved: true });
    }
    await this.set(setting, value);
    const chosen = { setting, requested: value, value, saved: true };
    this.confirm(chosen);
    return chosen;
  }
  private async set(setting: Setting, value: string): Promise<void> {
    const option = this.settingOption(setting);
    if (option) await this.selectOption(option, value);
    else await this.selectAdvertised(this.models, 'Model', value);
  }
  private async applyOptions(
    options: AcpSessionSettings['options'],
    choice: AgentModelChoice | undefined,
  ): Promise<void> {
    for (const [id, value] of Object.entries(options ?? {})) {
      const replaced = (['model', 'effort'] as const).some(
        (setting) => choice?.[setting] !== undefined && id === this.settingOption(setting)?.['id'],
      );
      if (replaced) continue;
      const option = this.config?.find((item) => item['id'] === id);
      await this.selectOption(option, value);
    }
  }
  private confirm({ setting, requested, value, saved }: Chosen): void {
    const reported = this.current(setting) ?? notReported;
    if (reported !== value)
      throw rejected(setting, requested, 'unconfirmed', {
        candidates: [],
        total: this.offered(setting).length,
        reported,
        ...(saved ? { saved } : {}),
      });
  }
  /** What the agent reported last. */
  runSettings(): AgentRunSettings {
    const model = this.current('model');
    const name = model && this.offered('model').find(({ value }) => value === model)?.name;
    return {
      model: model ?? notReported,
      effort: this.current('effort') ?? notReported,
      ...(name && name !== model ? { modelName: name } : {}),
    };
  }
  private settingOption(setting: Setting): Fields | undefined {
    const category = setting === 'model' ? 'model' : 'thought_level';
    const found = this.config?.find((option) => option['category'] === category);
    if (found || setting === 'model') return found;
    return this.config?.find((option) => effortOptions.includes(text(option['id'])));
  }
  private current(setting: Setting): string | undefined {
    const option = this.settingOption(setting);
    if (option) return text(option['currentValue']) || undefined;
    return setting === 'model' ? text(this.models['currentModelId']) || undefined : undefined;
  }
  private offered(setting: Setting): Offered[] {
    const option = this.settingOption(setting);
    if (option) return selectValues(option['options']);
    const listed = setting === 'model' ? this.models['availableModels'] : undefined;
    if (!Array.isArray(listed)) return [];
    return listed.map((item) => ({
      value: text(object(item)['modelId']),
      name: text(object(item)['name']),
    }));
  }
  private async choose(setting: Setting, requested: string): Promise<Chosen> {
    const none = () => rejected(setting, requested, 'unsupported', { candidates: [], total: 0 });
    let offered = this.offered(setting);
    // A selector whose list is still empty gets the same wait as a short one.
    if (!offered.length && !this.settingOption(setting)) throw none();
    let match = matchChoice(requested, offered);
    const certain = 'value' in match && match.exact;
    if (setting === 'model' && !certain && offered.length <= shortList) {
      await this.reloadModels();
      offered = this.offered(setting);
      match = matchChoice(requested, offered);
    }
    if (!offered.length) throw none();
    if (!('value' in match)) {
      const { ambiguous, candidates, total } = match;
      const reason = ambiguous ? 'ambiguous' : 'unavailable';
      throw rejected(setting, requested, reason, { candidates, total });
    }
    await this.set(setting, match.value);
    const chosen = { setting, requested, value: match.value };
    this.confirm(chosen);
    return chosen;
  }
  /** Waits for a fuller list. An agent that sends none returns it when its model is set again. */
  private async reloadModels(): Promise<void> {
    const option = this.settingOption('model');
    if (!option) return;
    await new Promise<void>((resolve) => {
      const stop = this.after(listWaitMs, resolve);
      this.updated = () => {
        stop();
        resolve();
      };
    });
    this.updated = undefined;
    if (this.offered('model').length > shortList) return;
    await this.request(
      'session/set_config_option',
      { configId: text(option['id']), value: option['currentValue'] ?? null },
      (result) => {
        this.setOptions(object(result)['configOptions']);
        this.report();
      },
    ).catch(() => {
      // The first list still decides.
    });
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

/** A named value that the task cannot use. */
function rejected(
  setting: Setting,
  requested: string,
  reason: AgentRejectionDetail['reason'],
  detail: Pick<AgentRejectionDetail, 'candidates' | 'total' | 'reported' | 'saved'>,
): AcpStartupError {
  const code =
    reason === 'unconfirmed' ? 'session_settings_failed' : 'session_settings_unavailable';
  return new AcpStartupError(code, undefined, { setting, reason, requested, ...detail });
}

/** The values of a select option, with its groups opened. */
function selectValues(options: JsonValue | undefined): Offered[] {
  if (!Array.isArray(options)) return [];
  return options.flatMap((item) => {
    const option = object(item);
    if (Array.isArray(option['options'])) return selectValues(option['options']);
    const value = text(option['value']);
    return value ? [{ value, name: text(option['name']) }] : [];
  });
}

function hasSelectValue(options: JsonValue | undefined, value: string | boolean): boolean {
  return selectValues(options).some((option) => option.value === value);
}
