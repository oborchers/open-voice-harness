import type { LiveAdapterDescriptor } from '@ovh/core/contracts';

export function requireLiveCapabilities(
  descriptor: LiveAdapterDescriptor,
  cases: readonly { transport: string; model?: string; capabilities: readonly string[] }[],
): void {
  const { id, settings, interruption, tools, context, resume, fork, usage } = descriptor;
  const modelOptions = settings.find(({ key }) => key === 'model')?.options;
  const models = modelOptions?.map(({ value }) => value) ?? [undefined];
  const responsesModels = settings.find(({ key }) => key === 'responsesModel')?.options ?? [];
  const required = [
    'audio',
    ...responsesModels.map(({ value }) => 'responses-backend:' + value),
    ...interruption.sources.map((source) => 'interruption:' + source),
    ...tools.modes.map((mode) => 'tools:' + mode),
    ...tools.hostedTools.map((tool) => 'hosted:' + tool),
    'context:' + context.injection,
    ...(context.compression ? ['context:compression'] : []),
    'usage:' + (usage.reporting ?? usage.unit),
    ...(interruption.manualStop === 'supported' ? ['manual-stop'] : []),
    ...(resume === 'supported' ? ['resume'] : []),
    ...(fork === 'supported' ? ['fork'] : []),
    ...(tools.modes.includes('responses')
      ? [
          ...['default', 'configured', 'off', 'invalid'].map(
            (state) => 'responses-options:' + state,
          ),
          'audio-options:default',
          'audio-options:configured',
        ]
      : []),
    ...(interruption.sources.includes('provider')
      ? [
          'default',
          'configured',
          // Provider detection can only be off where a local detector takes its place.
          ...(interruption.sources.includes('local') ? ['off'] : []),
          'invalid',
        ].map((state) => 'speech-detection:' + state)
      : []),
  ];
  for (const transport of descriptor.transports) {
    for (const model of models) {
      const verified = new Set(
        cases
          .filter((scenario) => scenario.transport === transport && scenario.model === model)
          .flatMap(({ capabilities }) => capabilities),
      );
      const checks = model ? ['model:' + model, ...required] : required;
      const missing = checks.find((capability) => !verified.has(capability));
      if (missing)
        throw new Error(
          `Missing Live capability probe for ${id} on ${transport}${model ? ' with ' + model : ''}: ${missing}`,
        );
    }
  }
}
