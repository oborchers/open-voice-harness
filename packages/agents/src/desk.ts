import { InputError, InvalidInput } from '@ovh/core/contracts';
import type {
  JsonValue,
  LiveTool,
  PreviewAnswerInput,
  PreviewStatusInput,
  ToolExecutionContext,
} from '@ovh/core/contracts';

/** Decisions and sheets of the working folder, as the core offers them to a call. */
export interface DeskPort {
  /** The canvas preview. Off, the tools are what they were without it. */
  enabled(): boolean;
  list(name?: string, offset?: number): Promise<object>;
  brief(): object;
  read(id: string, offset: number): Promise<object>;
  answer(input: DeskReply): Promise<object>;
}

interface DeskReply {
  id: string;
  option_ids?: string[];
  values?: Record<string, string>;
  text?: string;
  kind?: 'question' | 'later';
  until?: string;
  request_id: string;
}

/** A decision or sheet is named by its ID or by its number. No other ID is digits alone. */
const named = (id: string): boolean => /^(dec_|doc_|\d{1,6}$)/.test(id);

function requireUser(context: ToolExecutionContext | undefined): void {
  if (context?.taskId) throw new InputError('Decisions require the user conversation');
}

/** The part of `status` that the preview adds. Undefined when the call is about something else. */
export function deskStatus(
  desk: DeskPort | undefined,
  input: PreviewStatusInput,
  context?: ToolExecutionContext,
): Promise<JsonValue> | undefined {
  if (!desk?.enabled()) return;
  if (input.view === 'decisions') {
    requireUser(context);
    return desk.list(input.topic, input.offset) as Promise<JsonValue>;
  }
  if (input.id === undefined || !named(input.id)) return;
  requireUser(context);
  return desk.read(input.id, input.offset ?? 0) as Promise<JsonValue>;
}

/** The part of `answer` that the preview adds. Undefined when the ID names something else. */
export function deskAnswer(
  desk: DeskPort | undefined,
  input: PreviewAnswerInput,
  requestId: () => string,
  context?: ToolExecutionContext,
): Promise<JsonValue> | undefined {
  if (!desk?.enabled() || !named(input.id)) return;
  requireUser(context);
  const { id, option_id, option_ids, content_json, text, kind, until } = input;
  const chosen = option_ids?.length ? option_ids : option_id ? [option_id] : undefined;
  return desk.answer({
    id,
    request_id: requestId(),
    ...(chosen ? { option_ids: chosen } : {}),
    ...(content_json ? { values: fieldValues(content_json) } : {}),
    ...(text ? { text } : {}),
    ...(kind ? { kind } : {}),
    ...(until ? { until } : {}),
  }) as Promise<JsonValue>;
}

function fieldValues(json: string): Record<string, string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    parsed = undefined;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new InvalidInput('content_json: must be a JSON object by field ID');
  return Object.fromEntries(
    Object.entries(parsed).map(([name, value]) => [
      name,
      typeof value === 'string' ? value : JSON.stringify(value),
    ]),
  );
}

/** A declaration that holds the preview's text and fields only while the preview is on. */
export function withPreview(
  definition: LiveTool,
  preview: Pick<LiveTool, 'description' | 'parameters'>,
  enabled: () => boolean,
): LiveTool {
  return {
    ...definition,
    get description() {
      return enabled() ? preview.description : definition.description;
    },
    get parameters() {
      return enabled() ? preview.parameters : definition.parameters;
    },
  };
}
