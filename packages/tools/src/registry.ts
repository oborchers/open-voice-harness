import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import type { AnySchema, ValidateFunction } from 'ajv';
import { describeInvalidInput } from '@ovh/core/contracts';
import type { JsonValue, LiveTool, ToolBoundary, ToolRegistration } from '@ovh/core/contracts';

import type { EffectExecutor, EffectPermit, ToolEffect } from '@ovh/core/effect-executor';
import { omitNulls } from './optional-fields';
import { unknownTool } from './unknown-tool';

interface Entry extends ToolEffect {
  definition: LiveTool;
  taskOnly: boolean;
  /** Someone else wrote the schema, so voice declares only the form every provider takes. */
  external: boolean;
  /** A tool of a connected server. Its schema was made fit for the providers before. */
  connected?: true;
}
function objectSchema(schema: { [key: string]: unknown }): boolean {
  const props = schema['properties'];
  const required = schema['required'];
  if (
    schema['additionalProperties'] !== false ||
    !props ||
    typeof props !== 'object' ||
    Array.isArray(props) ||
    !Array.isArray(required)
  )
    return false;
  return (
    Object.keys(props).every((key) => required.includes(key)) &&
    Object.values(props).every(providerSchema)
  );
}
/** Conservative strict-mode subset: never silently remove schema constraints. */
export function providerSchema(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const schema = value as { [key: string]: unknown };
  const supported = [
    'type',
    'description',
    'title',
    'enum',
    'properties',
    'required',
    'additionalProperties',
    'items',
    'anyOf',
    'minimum',
    'maximum',
    'minLength',
    'maxLength',
  ];
  if (Object.keys(schema).some((key) => !supported.includes(key))) return false;
  const type = schema['type'];
  const containsObject = type === 'object' || (Array.isArray(type) && type.includes('object'));
  if (containsObject && !objectSchema(schema)) return false;
  if ('items' in schema && !providerSchema(schema['items'])) return false;
  const branches = schema['anyOf'];
  return branches === undefined || (Array.isArray(branches) && branches.every(providerSchema));
}
/** Canonical root, provider restrictions are applied only when projecting a catalog. */
export function canonicalSchema(value: unknown): boolean {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    'type' in value &&
    value.type === 'object'
  );
}
/** Nullable optional arguments of an external tool have an explicit strict representation.
 * Canonical validation still accepts omission, so existing direct callers keep working. */
function strictProjection(definition: LiveTool): LiveTool {
  const schema = definition.parameters;
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return definition;
  const properties = schema['properties'];
  const required = schema['required'];
  if (
    !properties ||
    typeof properties !== 'object' ||
    Array.isArray(properties) ||
    !Array.isArray(required)
  )
    return definition;
  const optional = Object.keys(properties).filter((key) => !required.includes(key));
  if (!optional.every((key) => nullable(properties[key]))) return definition;
  return { ...definition, parameters: { ...schema, required: Object.keys(properties) } };
}
function nullable(schema: JsonValue | undefined): boolean {
  return (
    !!schema &&
    typeof schema === 'object' &&
    !Array.isArray(schema) &&
    Array.isArray(schema['type']) &&
    schema['type'].includes('null')
  );
}
export class Tools implements ToolRegistration, EffectExecutor {
  private readonly entries = new Map<string, Entry>();
  private readonly withdrawn = new Map<string, Entry>();
  private readonly ajv = addFormats(new Ajv({ strict: false, strictSchema: true, verbose: true }));
  readonly unavailable: { name: string; reason: string }[] = [];
  constructor(
    private readonly boundary: ToolBoundary,
    private readonly enabled?: string[],
  ) {}
  register(
    definition: LiveTool,
    handler: Entry['handler'],
    accepts?: LiveTool['parameters'],
  ): void {
    this.registerTool(definition, handler, `tool:${definition.name}`);
    const entry = this.entries.get(definition.name);
    if (entry && accepts)
      Object.assign(entry, this.omitting(accepts, this.ajv.compile(accepts as AnySchema), handler));
  }
  /** A tool of this runtime. Each of its optional fields may be left out or sent as null. */
  registerTool(
    definition: LiveTool,
    handler: Entry['handler'],
    source: Entry['source'],
    target?: Entry['target'],
    taskOnly = false,
  ): void {
    this.add(definition, { handler, source, taskOnly, external: false, ...(target && { target }) });
  }
  /** A tool whose schema someone else wrote, such as a connected server. It stays as written. */
  registerExternal(
    definition: LiveTool,
    handler: Entry['handler'],
    source: Entry['source'],
    target?: Entry['target'],
  ): void {
    const external = true;
    this.add(definition, { handler, source, taskOnly: false, external, ...(target && { target }) });
  }
  /**
   * A tool of a connected MCP server. The permission for mcp_call covers it too, and the server
   * integration checks its arguments, so that a wrong field is named.
   */
  registerConnected(
    definition: LiveTool,
    handler: Entry['handler'],
    source: Entry['source'],
    target?: Entry['target'],
  ): void {
    const flags = { taskOnly: false, external: true, connected: true as const };
    this.add(definition, { handler, source, ...flags, ...(target && { target }) });
  }
  /** Whether the name is a tool of a connected server. */
  connected(name: string): boolean {
    return this.entries.get(name)?.connected === true;
  }
  /** How many tools of this runtime take room in an offer. */
  ownCount(): number {
    return this.listed().filter((entry) => !entry.connected && !entry.taskOnly).length;
  }
  /** The tools of this runtime come first, so that connected servers never displace them. */
  private listed(): Entry[] {
    const all = [...this.entries.values()];
    return [...all.filter((entry) => !entry.connected), ...all.filter((entry) => entry.connected)];
  }
  private checking(
    validate: ValidateFunction,
    prepare: (input: JsonValue) => JsonValue = (input) => input,
  ): Pick<Entry, 'validate' | 'explain'> {
    return {
      validate: (input) => validate(prepare(input)) === true,
      explain: (input) => {
        validate(prepare(input));
        return describeInvalidInput('Invalid tool arguments', validate.errors);
      },
    };
  }
  private omitting(
    schema: LiveTool['parameters'],
    validate: ValidateFunction,
    handler: Entry['handler'],
  ): Pick<Entry, 'validate' | 'explain' | 'handler'> {
    return {
      ...this.checking(validate, (input) => omitNulls(schema, input)),
      handler: (input, signal, context) => handler(omitNulls(schema, input), signal, context),
    };
  }
  private add(definition: LiveTool, entry: Omit<Entry, 'definition' | 'validate'>): void {
    const { taskOnly, external, handler, connected } = entry;
    if (!taskOnly && !this.permitted(definition.name, connected)) return;
    if (this.entries.has(definition.name)) throw new Error('Duplicate tool name');
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(definition.name) || !canonicalSchema(definition.parameters)) {
      this.unavailable.push({
        name: definition.name,
        reason: 'Unsupported provider schema or name',
      });
      return;
    }
    if (connected) {
      const validate = (input: JsonValue) =>
        !!input && typeof input === 'object' && !Array.isArray(input);
      this.entries.set(definition.name, { ...entry, definition, validate });
      return;
    }
    try {
      const validate = this.ajv.compile(definition.parameters as AnySchema);
      if (external && !providerSchema(strictProjection(definition).parameters))
        this.unavailable.push({
          name: definition.name,
          reason: 'Unsupported provider schema or name',
        });
      this.entries.set(definition.name, {
        ...entry,
        definition,
        ...(external
          ? this.checking(validate)
          : this.omitting(definition.parameters, validate, handler)),
      });
    } catch {
      this.unavailable.push({ name: definition.name, reason: 'Invalid input schema' });
    }
  }
  /** Whether the profile's tool list takes a tool of this name. */
  permits(name: string, connected: boolean): boolean {
    return this.permitted(name, connected ? true : undefined);
  }
  private permitted(name: string, connected?: true): boolean {
    if (!this.enabled || this.enabled.includes(name)) return true;
    return connected === true && this.enabled.includes('mcp_call');
  }
  /** A whole catalog quotes one description per tool. One write each would block the server. */
  batch<T>(work: () => T): T {
    return this.boundary.batch ? this.boundary.batch(work) : work();
  }
  externalDescription(source: string, text: string): string {
    return JSON.stringify(
      this.boundary.envelope({
        id: this.boundary.next(),
        source,
        kind: 'tool_description',
        time: this.boundary.now(),
        text,
      }),
    );
  }
  removeTool(name: string, source: string): void {
    if (this.withdrawn.get(name)?.source === source) this.withdrawn.delete(name);
    const entry = this.entries.get(name);
    if (entry?.source !== source) return;
    this.entries.delete(name);
    if (!entry.connected) this.ajv.removeSchema(entry.definition.parameters as AnySchema);
  }
  /** Keep an old call's guarded handler reachable without advertising its stale declaration. */
  withdrawTool(name: string, source: string): void {
    const entry = this.entries.get(name);
    if (entry?.source !== source) return;
    this.removeTool(name, source);
    this.withdrawn.set(name, entry);
  }
  replaceTool(
    definition: LiveTool,
    handler: Entry['handler'],
    source: string,
    target?: Entry['target'],
  ): void {
    this.removeTool(definition.name, source);
    this.registerConnected(definition, handler, source, target);
  }
  definitions(): LiveTool[] {
    return this.listed()
      .filter((entry) => !entry.taskOnly)
      .flatMap(({ definition, external }) => {
        const offered = external ? strictProjection(definition) : definition;
        if (external && !providerSchema(offered.parameters)) return [];
        const { name, description, parameters, effect } = offered;
        return [{ name, description, parameters, ...(effect ? { effect } : {}) }];
      });
  }
  modelDefinitions(task = false): LiveTool[] {
    return this.listed()
      .filter((entry) => task || !entry.taskOnly)
      .map(({ definition }) => definition);
  }
  unknownTool(): JsonValue {
    return unknownTool(
      'No tool with this name is available here. Nothing was sent.',
      this.entries.has('mcp_discover')
        ? 'Search with mcp_discover, then call the exact name that it shows. Do not guess another name.'
        : 'Use only the tools that you were offered.',
    );
  }
  validateArguments(name: string, input: JsonValue): boolean {
    return this.entries.get(name)?.validate(input) === true;
  }
  lookup(_permit: EffectPermit, name: string, model = false, task = false): Entry | undefined {
    const entry = this.entries.get(name) ?? this.withdrawn.get(name);
    return entry &&
      (task || !entry.taskOnly) &&
      (model ||
        !entry.external ||
        entry.connected ||
        providerSchema(strictProjection(entry.definition).parameters))
      ? entry
      : undefined;
  }
}
