import { generateText, isStepCount, jsonSchema } from 'ai';
import type { LanguageModel, ToolSet } from 'ai';
import { modelCapabilities } from './model-capabilities';
import { captureMessages, modelMessages } from './model-messages';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type {
  JsonValue,
  LiveTool,
  ModelConfig,
  ModelHttp,
  ModelProvider,
} from '@ovh/core/contracts';

/** No schema constraints are removed. Provider SDKs own their wire translation. */
export function modelTools(definitions: LiveTool[]): ToolSet {
  return Object.fromEntries(
    definitions.map((definition) => [
      definition.name,
      {
        description: definition.description,
        inputSchema: jsonSchema<JsonValue>(
          definition.parameters as Parameters<typeof jsonSchema>[0],
        ),
      },
    ]),
  );
}
/** Creates a single-step adapter. It receives credentials only from platform. */
export function sdkModelProvider(options: {
  config: ModelConfig;
  http: ModelHttp;
  key: () => Promise<string | undefined>;
}): ModelProvider {
  const { config } = options;
  if (!['anthropic', 'openai', 'openai-compatible'].includes(config.adapter))
    throw new Error('Unknown model adapter');
  if (config.adapter === 'openai-compatible' && !config.base_url)
    throw new Error('Compatible model requires base_url');
  return {
    capabilities: (signal) => modelCapabilities(config, options.http, signal),
    async turn(input, signal) {
      signal.throwIfAborted();
      const model = languageModel(options, await options.key());
      signal.throwIfAborted();
      const result = await generateText({
        model,
        system: input.instructions,
        messages: modelMessages(input),
        tools: modelTools(input.tools),
        ...(input.maxOutputTokens === undefined ? {} : { maxOutputTokens: input.maxOutputTokens }),
        providerOptions: providerOptions(config),
        include: { responseBody: config.adapter === 'openai-compatible' },
        maxRetries: 0,
        stopWhen: isStepCount(1),
        abortSignal: signal,
      });
      signal.throwIfAborted();
      const toolCalls = result.toolCalls.map((call) => {
        if (
          ('invalid' in call && call.invalid) ||
          !call.input ||
          typeof call.input !== 'object' ||
          Array.isArray(call.input)
        )
          throw new Error('Invalid model tool call');
        return { name: call.toolName, input: call.input as JsonValue, id: call.toolCallId };
      });
      const tokens = result.totalUsage.totalTokens;
      return {
        text: result.text,
        toolCalls,
        finish: result.finishReason === 'length' ? 'limit' : toolCalls.length ? 'tools' : 'stop',
        ...(tokens === undefined ? {} : { tokens }),
        ...(result.usage.inputTokens === undefined
          ? {}
          : { inputTokens: result.usage.inputTokens }),
        ...(result.usage.outputTokens === undefined
          ? {}
          : { outputTokens: result.usage.outputTokens }),
        messages: captureMessages(
          result.responseMessages,
          result.response.body,
          config.adapter === 'openai-compatible',
        ),
      };
    },
  };
}
function languageModel(
  options: Parameters<typeof sdkModelProvider>[0],
  key: string | undefined,
): LanguageModel {
  const { config, http } = options;
  const settings = {
    fetch: http as typeof globalThis.fetch,
  };
  if (config.adapter === 'openai-compatible')
    return createOpenAICompatible({
      ...settings,
      baseURL: config.base_url!,
      name: 'compatible',
      ...(key ? { apiKey: key } : {}),
    })(config.model);
  if (!key) throw new Error('Model credential unavailable');
  if (config.adapter === 'anthropic')
    return createAnthropic({
      ...settings,
      apiKey: key,
      baseURL: config.base_url ?? 'https://api.anthropic.com/v1',
    })(config.model);
  return createOpenAI({
    ...settings,
    apiKey: key,
    baseURL: config.base_url ?? 'https://api.openai.com/v1',
  }).chat(config.model);
}

function providerOptions(
  config: ModelConfig,
): NonNullable<Parameters<typeof generateText>[0]['providerOptions']> {
  const options = structuredClone(config.provider_options ?? {}) as NonNullable<
    Parameters<typeof generateText>[0]['providerOptions']
  >;
  if (config.adapter === 'openai-compatible' && config.reasoning_enabled !== undefined)
    options['compatible'] = {
      ...options['compatible'],
      reasoning: { enabled: config.reasoning_enabled },
    };
  if (config.adapter === 'openai-compatible' && config.thinking_enabled !== undefined)
    options['compatible'] = {
      ...options['compatible'],
      thinking: { type: config.thinking_enabled ? 'enabled' : 'disabled' },
    };
  return options;
}
