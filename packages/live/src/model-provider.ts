import {
  APICallError,
  generateText,
  isStepCount,
  jsonSchema,
  Output,
  streamText,
  wrapLanguageModel,
} from 'ai';
import type { LanguageModel, ToolSet } from 'ai';
import { InputError } from '@ovh/core/contracts';
import { modelCapabilities } from './model-capabilities';
import { trackModelUsage } from './model-usage';
import {
  captureMessages,
  dialectReasoning,
  modelMessages,
  streamReasoning,
} from './model-messages';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogle } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type {
  JsonValue,
  LiveTool,
  ModelAttachmentSource,
  ModelConfig,
  ModelHttp,
  ModelProvider,
  ModelUsageObserver,
  ModelStep,
  ModelTurn,
} from '@ovh/core/contracts';

const externalAdapter = 'openai-compatible';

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
  maxRetries?: number;
  usage?: ModelUsageObserver;
}): ModelProvider {
  const { config } = options;
  if (!['anthropic', 'google', 'openai', externalAdapter].includes(config.adapter))
    throw new Error('Unknown model adapter');
  if (['anthropic', 'google'].includes(config.adapter) && config.api !== undefined)
    throw new Error('OpenAI API selection requires an OpenAI adapter');
  if (config.adapter === externalAdapter && !config.base_url)
    throw new Error('Compatible model requires base_url');
  async function turn(
    input: ModelTurn,
    signal: AbortSignal,
    onText?: (text: string) => void,
    sources?: readonly ModelAttachmentSource[],
  ) {
    signal.throwIfAborted();
    const key = await options.key();
    if (!key && config.adapter !== externalAdapter)
      throw new Error('Model credential reference required');
    const responses = usesResponses(config);
    const usage = trackModelUsage(config, options.http, Boolean(key), options.usage, responses);
    const model = languageModel({ config, http: usage.http }, key);
    signal.throwIfAborted();
    const externalChat = config.adapter === externalAdapter && !responses;
    const maxOutputTokens =
      input.maxOutputTokens === undefined || config.max_output_tokens === undefined
        ? (input.maxOutputTokens ?? config.max_output_tokens)
        : Math.min(input.maxOutputTokens, config.max_output_tokens);
    const request = {
      model,
      system: input.instructions,
      messages: modelMessages(input, config.adapter, responses, sources, config.image_input),
      tools: modelTools(input.tools),
      ...generationSettings(config),
      ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
      providerOptions: providerOptions(config),
      ...structuredOutput(input.output),
      ...(options.maxRetries === undefined ? {} : { maxRetries: options.maxRetries }),
      stopWhen: isStepCount(1),
      ...(options.usage ? { onLanguageModelCallEnd: usage.finish } : {}),
      abortSignal: signal,
    };
    const result =
      config.stream === false
        ? singleResponse(request, externalChat, responses, usage.reportedAmount)
        : streamedResponse(request, {
            externalChat,
            responses,
            ...(usage.reportedAmount ? { reportedAmount: usage.reportedAmount } : {}),
            ...(onText ? { onText } : {}),
          });
    return result.catch((error: unknown) => {
      if (rejectsImages(error) && hasImages(input, sources))
        throw new InputError(
          'The provider rejected the image input. Choose a text model that supports images, or check the image format and resend.',
        );
      throw error;
    });
  }
  return {
    capabilities: (signal) => modelCapabilities(config, options.http, signal),
    turn,
    turnWithAttachments: turn,
  };
}

function structuredOutput(output: ModelTurn['output']) {
  if (!output) return {};
  const schema = jsonSchema(output.schema as Parameters<typeof jsonSchema>[0]);
  return { output: Output.object({ name: output.name, schema }) };
}

function rejectsImages(error: unknown): boolean {
  return (
    APICallError.isInstance(error) &&
    [400, 415, 422].includes(error.statusCode ?? 0) &&
    /image|vision/i.test(error.message)
  );
}

function hasImages(input: ModelTurn, sources: readonly ModelAttachmentSource[] | undefined) {
  const image = ({
    attachment,
  }: ModelAttachmentSource | NonNullable<ModelTurn['attachments']>[number]) =>
    attachment.kind === 'image';
  return input.attachments?.some(image) || sources?.some(image);
}

type Request = Parameters<typeof generateText>[0];
type Result = Pick<
  Awaited<ReturnType<typeof generateText>>,
  'text' | 'toolCalls' | 'finishReason' | 'usage' | 'responseMessages'
>;

async function singleResponse(
  request: Request,
  externalChat: boolean,
  responses: boolean,
  reportedAmount?: (body: unknown) => void,
): Promise<ModelStep> {
  const result = await generateText({
    ...request,
    include: { responseBody: externalChat || responses || Boolean(reportedAmount) },
  });
  reportedAmount?.(result.response.body);
  request.abortSignal?.throwIfAborted();
  const body = result.response.body as ResponseStatus | undefined;
  if (responses && body?.status !== 'incomplete') assertCompleteItems(body?.output);
  return modelStep(
    result,
    externalChat ? dialectReasoning(body) : undefined,
    !responses || body?.status !== 'incomplete',
  );
}

async function streamedResponse(
  request: Request,
  options: {
    externalChat: boolean;
    responses: boolean;
    onText?: (text: string) => void;
    reportedAmount?: (body: unknown) => void;
  },
): Promise<ModelStep> {
  const result = streamText({
    ...request,
    include: {
      rawChunks: options.externalChat || options.responses || Boolean(options.reportedAmount),
    },
    onError() {},
  });
  const reasoning = streamReasoning();
  const protocol = responseStreamStatus();
  for await (const part of result.fullStream) {
    request.abortSignal?.throwIfAborted();
    if (part.type === 'error') throw part.error;
    if (part.type === 'text-delta') options.onText?.(part.text);
    if (part.type === 'raw') {
      options.reportedAmount?.(part.rawValue);
      if (options.externalChat) reasoning.add(part.rawValue);
      if (options.responses) protocol.record(part.rawValue);
    }
  }
  request.abortSignal?.throwIfAborted();
  const [text, toolCalls, finishReason, usage, responseMessages] = await Promise.all([
    result.text,
    result.toolCalls,
    result.finishReason,
    result.usage,
    result.responseMessages,
  ]);
  if (!options.responses) assertChatStreamFinish(finishReason);
  return modelStep(
    { text, toolCalls, finishReason, usage, responseMessages },
    reasoning.details(),
    !options.responses || protocol.complete(),
  );
}

function assertChatStreamFinish(finishReason: Result['finishReason']): void {
  if (finishReason === 'interrupted' || finishReason === 'other')
    throw new InputError('Text model stream ended without a complete response');
}

type ResponseItem = { type: string; status?: string };
type ResponseStatus = { status?: string; output?: ResponseItem[] };

function responseStreamStatus() {
  let terminal: 'response.completed' | 'response.incomplete' | undefined;
  const items: ResponseItem[] = [];
  return {
    record(raw: unknown) {
      const { type, item } = raw as { type?: string; item?: ResponseItem };
      if (type === 'response.completed' || type === 'response.incomplete') terminal = type;
      if (type === 'response.output_item.done' && item) items.push(item);
    },
    complete() {
      if (!terminal) throw new Error('Model stream ended before the response finished');
      if (terminal === 'response.incomplete') return false;
      assertCompleteItems(items);
      return true;
    },
  };
}

function assertCompleteItems(items: ResponseItem[] | undefined): void {
  if (
    items?.some(({ type, status }) => type === 'function_call' && status && status !== 'completed')
  )
    throw new Error('Incomplete model tool call');
}

function modelStep(result: Result, details: JsonValue[] | undefined, complete: boolean): ModelStep {
  if (result.finishReason === 'error') throw new Error('Model response failed');
  const finish = !complete || result.finishReason === 'length' ? 'limit' : 'stop';
  const canCall =
    complete && (result.finishReason === 'tool-calls' || result.finishReason === 'stop');
  const toolCalls = canCall
    ? result.toolCalls.map((call) => {
        if ('invalid' in call && call.invalid) throw new Error('Invalid model tool call');
        if (!call.input || typeof call.input !== 'object' || Array.isArray(call.input))
          throw new Error('Invalid model tool call');
        return { name: call.toolName, input: call.input as JsonValue, id: call.toolCallId };
      })
    : [];
  const { totalTokens, inputTokens, outputTokens } = result.usage;
  return {
    text: result.text,
    toolCalls,
    finish: toolCalls.length ? 'tools' : finish,
    ...(totalTokens === undefined ? {} : { tokens: totalTokens }),
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(outputTokens === undefined ? {} : { outputTokens }),
    messages: captureMessages(result.responseMessages, details),
  };
}

export function usesResponses(config: ModelConfig): boolean {
  return config.api === 'responses' || (config.adapter === 'openai' && config.api === undefined);
}

function generationSettings(config: ModelConfig) {
  return {
    ...(config.temperature === undefined ? {} : { temperature: config.temperature }),
    ...(config.top_p === undefined ? {} : { topP: config.top_p }),
    ...(config.top_k === undefined ? {} : { topK: config.top_k }),
    ...(config.frequency_penalty === undefined
      ? {}
      : { frequencyPenalty: config.frequency_penalty }),
    ...(config.presence_penalty === undefined ? {} : { presencePenalty: config.presence_penalty }),
    ...(config.seed === undefined ? {} : { seed: config.seed }),
    ...(config.stop_sequences === undefined ? {} : { stopSequences: config.stop_sequences }),
  };
}

function languageModel(
  options: { config: ModelConfig; http: ModelHttp },
  key: string | undefined,
): LanguageModel {
  const { config, http } = options;
  const settings = {
    fetch: http as typeof globalThis.fetch,
  };
  if (config.adapter === externalAdapter && !usesResponses(config))
    return createOpenAICompatible({
      ...settings,
      baseURL: config.base_url!,
      name: 'compatible',
      ...(key ? { apiKey: key } : {}),
    })(config.model);
  if (config.adapter === 'anthropic')
    return createAnthropic({
      ...settings,
      apiKey: key!,
      baseURL: config.base_url ?? 'https://api.anthropic.com/v1',
    })(config.model);
  if (config.adapter === 'google')
    return createGoogle({
      ...settings,
      apiKey: key!,
      ...(config.base_url ? { baseURL: config.base_url } : {}),
    })(config.model);
  const openai = createOpenAI({
    ...settings,
    apiKey: key ?? 'unused',
    ...(key ? {} : { fetch: withoutAuthorization(http) }),
    baseURL: config.base_url ?? 'https://api.openai.com/v1',
  });
  if (!usesResponses(config)) return openai.chat(config.model);
  return wrapLanguageModel({
    model: openai.responses(config.model),
    middleware: {
      specificationVersion: 'v4',
      transformParams({ params }) {
        // OVH supplies the tool catalog and lets the endpoint choose its default mode.
        delete params.toolChoice;
        return Promise.resolve(params);
      },
    },
  });
}

function withoutAuthorization(http: ModelHttp): typeof globalThis.fetch {
  return ((url, init) => {
    const headers = new Headers(init?.headers);
    headers.delete('authorization');
    return http(url, { ...init, headers });
  }) as typeof globalThis.fetch;
}

function providerOptions(config: ModelConfig): NonNullable<Request['providerOptions']> {
  const options = structuredClone(config.provider_options ?? {}) as NonNullable<
    Request['providerOptions']
  >;
  if (config.adapter === 'google') {
    if (config.reasoning_effort !== undefined)
      options['google'] = geminiThinking(config.reasoning_effort, options['google'] ?? {});
  } else if (config.adapter === 'openai' || usesResponses(config)) {
    options['openai'] = openAiOptions(config, options['openai']);
  } else if (config.adapter === externalAdapter) {
    options['compatible'] = externalChatOptions(config, options['compatible'] ?? {});
  }
  return options;
}

function openAiOptions(
  config: ModelConfig,
  configured: NonNullable<Request['providerOptions']>[string] | undefined,
) {
  const openai = { ...configured };
  if (config.reasoning_effort !== undefined) openai['reasoningEffort'] = config.reasoning_effort;
  if (config.text_verbosity !== undefined) openai['textVerbosity'] = config.text_verbosity;
  if (config.store !== undefined) openai['store'] = config.store;
  // The SDK otherwise requests a detailed reasoning summary when effort is set.
  if (usesResponses(config)) {
    if (openai['reasoningEffort'] != null) openai['reasoningSummary'] ??= null;
    openai['passThroughUnsupportedFiles'] ??= true;
  }
  return openai;
}

function geminiThinking(effort: string, options: NonNullable<Request['providerOptions']>[string]) {
  const existing = options['thinkingConfig'];
  return {
    ...options,
    thinkingConfig: {
      ...(existing && typeof existing === 'object' && !Array.isArray(existing) ? existing : {}),
      thinkingLevel: effort,
    },
  };
}

function externalChatOptions(
  config: ModelConfig,
  options: NonNullable<Request['providerOptions']>[string],
) {
  const settings = { ...options };
  if (config.top_k !== undefined) settings['top_k'] = config.top_k;
  if (config.text_verbosity !== undefined) settings['textVerbosity'] = config.text_verbosity;
  if (config.reasoning_enabled !== undefined || config.reasoning_effort !== undefined) {
    const existing = settings['reasoning'];
    settings['reasoning'] = {
      ...(existing && typeof existing === 'object' && !Array.isArray(existing) ? existing : {}),
      ...(config.reasoning_enabled === undefined ? {} : { enabled: config.reasoning_enabled }),
      ...(config.reasoning_effort === undefined ? {} : { effort: config.reasoning_effort }),
    };
  }
  if (config.thinking_enabled !== undefined)
    settings['thinking'] = { type: config.thinking_enabled ? 'enabled' : 'disabled' };
  return settings;
}
