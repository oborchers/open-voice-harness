import type { LiveAdapterDescriptor } from '@ovh/core/contracts';

export function requireLiveCapabilities(
  descriptor: LiveAdapterDescriptor,
  cases: readonly { transport: string; capabilities: readonly string[] }[],
): void {
  const { id, settings, interruption, tools, context, resume, usage } = descriptor;
  const required = [
    'audio',
    ...settings
      .filter(({ key }) => key === 'model')
      .flatMap(({ options }) => options?.map(({ value }) => 'model:' + value) ?? []),
    ...interruption.sources.map((source) => 'interruption:' + source),
    ...tools.modes.map((mode) => 'tools:' + mode),
    ...tools.hostedTools.map((tool) => 'hosted:' + tool),
    'context:' + context.injection,
    'usage:' + (usage.reporting ?? usage.unit),
    ...(interruption.manualStop === 'supported' ? ['manual-stop'] : []),
    ...(resume === 'supported' ? ['resume'] : []),
  ];
  for (const transport of descriptor.transports) {
    const verified = new Set(
      cases
        .filter((scenario) => scenario.transport === transport)
        .flatMap(({ capabilities }) => capabilities),
    );
    for (const capability of required)
      if (!verified.has(capability))
        throw new Error(`Missing Live capability probe for ${id} on ${transport}: ${capability}`);
  }
}
