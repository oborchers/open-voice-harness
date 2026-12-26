import { expect } from 'bun:test';
import type { LiveAdapterDescriptor } from '@ovh/core/contracts';

const label = {
  local: 'Local',
  provider: 'Provider',
  none: 'None',
  responses: 'Responses',
  native: 'Native',
  unsupported: 'Unsupported',
  unverified: 'Unverified',
  supported: 'Supported',
  acknowledged: 'Acknowledged',
  unacknowledged: 'Unacknowledged',
} as const;

const mediaTrack = 'Negotiated WebRTC track';

export function verifyLiveMatrix(
  markdown: string,
  descriptors: LiveAdapterDescriptor[],
  takesAudio: (id: string) => boolean,
) {
  const sections = markdown.split(/^## /m).slice(1);
  expect(
    sections
      .map((section) => section.split('\n')[0])
      .filter((title) => title !== 'Text inference')
      .sort(),
  ).toEqual(descriptors.map(({ id }) => id).sort());
  for (const descriptor of descriptors) {
    const rows = matrixRows(markdown, descriptor.id);
    expect(Object.fromEntries(rows)).toMatchObject(
      descriptorRows(descriptor, takesAudio(descriptor.id)),
    );
  }
}

export function matrixRows(markdown: string, id: string): Map<string, string> {
  const section = markdown.split(/^## /m).find((part) => part.startsWith(id + '\n'));
  if (!section) throw new Error('Missing Live capability matrix for ' + id);
  const rows = new Map<string, string>();
  let responsesModels = false;
  for (const line of section.split('\n')) {
    if (!line.startsWith('|')) {
      responsesModels = false;
      continue;
    }
    if (line === '| Model | Effort choices | Default | Source | Checked |') responsesModels = true;
    if (responsesModels) continue;
    const [capability, provider, ovh, reason] = line
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim());
    if (capability === 'Capability' || capability === '---') continue;
    if (!capability || !provider || !ovh) throw new Error('Invalid Live matrix row for ' + id);
    if (provider.replace(/\[([^\]]+)\]\[[^\]]+\]/g, '$1') !== ovh && !reason)
      throw new Error(`Missing reason in Live matrix for ${id}: ${capability}`);
    expect(rows.has(capability)).toBe(false);
    rows.set(capability, ovh);
  }
  return rows;
}

function descriptorRows(descriptor: LiveAdapterDescriptor, audio: boolean) {
  const { interruption, tools, context, usage } = descriptor;
  const models = descriptor.settings.find(({ key }) => key === 'model')?.options;
  return {
    Models: models?.map(({ value }) => value).join(', ') ?? 'None',
    // Every adapter connects by SDP offer. Only one with audio gets a media track.
    Transports: 'WebRTC',
    'Audio input': audio ? mediaTrack : 'None',
    'Audio output': audio ? mediaTrack : 'None',
    Interruption: list(interruption.sources),
    'Stop speech from a button': label[interruption.manualStop],
    'How tools run': list(tools.modes),
    'Provider-run tools': tools.hostedTools.join(', ') || 'None',
    'Context updates': label[context.injection],
    ...(context.compression ? { 'Context compression': 'Automatic on the server' } : {}),
    'Context window': tokens(context.windowTokens),
    ...(context.instructionTokens
      ? { 'Startup instructions': tokens(context.instructionTokens) }
      : {}),
    'Context message size':
      context.appendTokens === Number.MAX_SAFE_INTEGER
        ? 'No practical cap'
        : tokens(context.appendTokens, ' content'),
    'Keep the same provider session': label[descriptor.resume],
    ...(descriptor.fork ? { 'Fork a stored provider session': label[descriptor.fork] } : {}),
    Usage:
      usage.unit === 'none'
        ? 'None'
        : `${usage.reporting === 'delta' ? 'Delta' : 'Cumulative'} ${usage.unit}`,
  };
}

function tokens(count: number | undefined, qualifier = '') {
  return count === undefined ? 'None' : `${count}${qualifier} tokens`;
}

function list(values: readonly (keyof typeof label)[]) {
  return values.map((value) => label[value]).join(', ') || 'None';
}
