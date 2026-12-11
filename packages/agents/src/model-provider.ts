import { generateText, isStepCount, jsonSchema } from 'ai';
import type { LanguageModel, ModelMessage, ToolSet } from 'ai';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type {
  JsonValue,
  LiveTool,
  ModelConfig,
  ModelHttp,
  ModelProvider,
  ModelTurn,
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
function messages(input: ModelTurn): ModelMessage[] {
  const result: ModelMessage[] = [{ role: 'user', content: input.task }];
  for (const [step, exchange] of input.exchanges.entries()) {
    if (exchange.results.length !== exchange.response.toolCalls.length)
      throw new Error('Model history requires one envelope per call');
    result.push({
      role: 'assistant',
      content: [
        { type: 'text', text: exchange.response.text },
        ...exchange.response.toolCalls.map((call, index) => ({
          type: 'tool-call' as const,
          toolCallId: `step_${step}_call_${index}`,
          toolName: call.name,
          input: call.input,
        })),
      ],
    });
    if (exchange.results.length)
      result.push({
        role: 'tool',
        content: exchange.results.map((envelope, index) => ({
          type: 'tool-result',
          toolCallId: `step_${step}_call_${index}`,
          toolName: exchange.response.toolCalls[index]!.name,
          output: { type: 'text', value: JSON.stringify({ external: envelope }) },
        })),
      });
  }
  return result;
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
    async turn(input, signal) {
      signal.throwIfAborted();
      const model = languageModel(options, await options.key());
      signal.throwIfAborted();
      const result = await generateText({
        model,
        system: input.instructions,
        messages: messages(input),
        tools: modelTools(input.tools),
        maxOutputTokens: input.maxOutputTokens,
        ...(config.adapter === 'openai-compatible' && config.reasoning_enabled !== undefined
          ? {
              providerOptions: { compatible: { reasoning: { enabled: config.reasoning_enabled } } },
            }
          : {}),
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
        return { name: call.toolName, input: call.input as JsonValue };
      });
      const tokens = result.totalUsage.totalTokens;
      return {
        text: result.text,
        toolCalls,
        finish: result.finishReason === 'length' ? 'limit' : toolCalls.length ? 'tools' : 'stop',
        ...(tokens === undefined ? {} : { tokens }),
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
