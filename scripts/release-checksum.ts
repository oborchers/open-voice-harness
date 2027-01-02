/**
 * A checksum of exactly what a recorded live result depends on, for one provider and one flow. A
 * result holds only for the checksum it was made with. The documentation is not part of it, and of
 * the web app only what holds the media connection, for the flows that check it.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveAdapterDefinitions } from '@ovh/live';
import type { RuntimeConfig } from '@ovh/core/contracts';
import { idleDefaults } from '../packages/core/src/settings/config';
import { adapterInput } from '../packages/server/src/bootstrap/adapter-profile';
import { coreFlows } from '../tests/live/tool-choice/flows';
import { newSetup } from '../tests/live/tool-choice/new-setup';
import { providerIds, type ProviderId } from '../tests/live/tool-choice/providers';
import { adapterFiles, commonFiles, connectionFiles, flowFiles } from './release-files';

export type ChecksumPart =
  'tools' | 'instructions' | 'adapters' | 'defaults' | 'call' | 'flows' | 'connection';
/** `connection` is there only for the flows that check it. */
export type Checksum = Partial<Record<ChecksumPart, string>>;

/** The sections of the runtime schema that declare tools of the voice and text models. */
const toolSections = ['x-agent-tools', 'x-builtins', 'x-mcp', 'x-typed-tools', 'x-preview-tools'];

type Json = Record<string, unknown>;

/** The tool sections and every definition that they refer to, so HTTP routes do not count. */
function declaredTools(schema: Json): string {
  const defs = (schema['$defs'] ?? {}) as Json;
  const used = new Map<string, unknown>();
  const visit = (value: unknown): void => {
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      // A tool names its input, a schema refers to a definition.
      const name =
        (key === '$ref' || key === 'input' || key === 'output') && typeof child === 'string'
          ? child.replace('#/$defs/', '')
          : undefined;
      if (name && name in defs && !used.has(name)) {
        used.set(name, defs[name]);
        visit(defs[name]);
      } else visit(child);
    }
  };
  const sections = toolSections.map((section) => {
    if (!schema[section]) throw new Error(`schemas/runtime.json has no ${section}`);
    visit(schema[section]);
    return [section, schema[section]];
  });
  return JSON.stringify([sections, [...used].sort(([a], [b]) => a.localeCompare(b, 'en'))]);
}

function files(root: string, pattern: string): string[] {
  const found = [...new Bun.Glob(pattern).scanSync({ cwd: root })].map((path) =>
    path.replaceAll('\\', '/'),
  );
  // A moved file must not silently leave the checksum.
  if (!found.length) throw new Error(`No file matches ${pattern}`);
  return found;
}

/** What a new setup of the provider resolves to: the settings and the model of its calls. */
export function setupDefaults(provider: string): { settings: object; resolved: object } {
  const { model, settings } = newSetup(provider);
  const definition = liveAdapterDefinitions().find(({ descriptor }) => descriptor.id === provider)!;
  // A setup writes a prompt and leaves the idle times at their defaults.
  const profile = { prompt: 'set', idle: idleDefaults, live: { adapter: provider } };
  const input = adapterInput(
    profile as unknown as RuntimeConfig['profile'],
    definition.descriptor,
    { model, ...settings },
  );
  return { settings: input.settings, resolved: definition.select(input).resolved };
}

/** Prices and the text of a refused call change no conversation. */
const noConversation = new Set(['billing', 'activeBilling', 'standbyBilling', 'rejectionMessage']);

/** JSON with sorted keys, so that only a value changes it. */
const stable = (value: unknown) =>
  JSON.stringify(value, (key, entry: unknown) => {
    if (noConversation.has(key)) return undefined;
    return entry && typeof entry === 'object' && !Array.isArray(entry)
      ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a.localeCompare(b, 'en')))
      : entry;
  });

const short = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);

export function checksum(
  provider: ProviderId,
  flow: string,
  root = '.',
  defaults: unknown = setupDefaults(provider),
): Checksum {
  const probe = flowFiles[flow];
  const known = coreFlows.find(({ id }) => id === flow);
  if (!probe || !known) throw new Error(`No files are listed for the flow ${flow}`);
  const read = (path: string) => readFileSync(join(root, path), 'utf8');
  const digest = (patterns: string[], extra = '') => {
    const paths = new Set(patterns.flatMap((pattern) => files(root, pattern)));
    const content = [...paths].sort().map((path) => `\0${path}\0${read(path)}`);
    return short(extra + content.join(''));
  };
  return {
    tools: digest(
      commonFiles.tools,
      declaredTools(JSON.parse(read('schemas/runtime.json')) as Json),
    ),
    instructions: digest(commonFiles.instructions),
    adapters: digest(adapterFiles[provider]),
    defaults: short(stable(defaults)),
    call: digest(commonFiles.call),
    flows: digest(probe),
    ...(known.connection ? { connection: digest(connectionFiles) } : {}),
  };
}

/** Every provider and probed flow, under `provider/flow`. */
export function checksums(root = '.'): Record<string, Checksum> {
  return Object.fromEntries(
    providerIds.flatMap((provider) => {
      const defaults = setupDefaults(provider);
      return coreFlows
        .filter(({ probe }) => probe)
        .map(({ id }) => [`${provider}/${id}`, checksum(provider, id, root, defaults)]);
    }),
  );
}

export function changedParts(recorded: Checksum, current: Checksum): ChecksumPart[] {
  return (Object.keys(current) as ChecksumPart[]).filter(
    (part) => recorded[part] !== current[part],
  );
}
