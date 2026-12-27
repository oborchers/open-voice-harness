import { textPage } from '@ovh/core/contracts';
import type { JsonValue, RemoteMcpTask } from '@ovh/core/contracts';

export const resultPageSize = 16000;

export function detailText(callId: string, result: JsonValue): string {
  const json = JSON.stringify(result);
  if (json.length <= resultPageSize) return json;
  return `Read the full result with status using id ${callId}.`;
}

export function fields(value: JsonValue | undefined): Record<string, JsonValue> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

export function completedText(result: Record<string, JsonValue>): string | undefined {
  const content = result['content'];
  const blocks = Array.isArray(content)
    ? content.flatMap((block) => {
        const { type, text, resultImage } = fields(block);
        return type === 'text' && typeof text === 'string' && text.trim()
          ? [{ text, image: resultImage === true }]
          : [];
      })
    : [];
  const own = blocks.filter(({ image }) => !image).map(({ text }) => text);
  const structured = result['structuredContent'];
  const main = own.length || structured === undefined ? own : [JSON.stringify(structured)];
  const notes = blocks.filter(({ image }) => image).map(({ text }) => text);
  return [...main, ...notes].join('\n\n') || undefined;
}

/**
 * Who answered, as `structuredContent.sender` of the result reports it. No other field is read,
 * and only a short identifier counts, so that free text never becomes a sender.
 */
export function reportedSender(result: JsonValue | undefined): string | undefined {
  const { sender } = fields(fields(result)['structuredContent']);
  return typeof sender === 'string' && /^[\w.-]{1,64}$/.test(sender) ? sender : undefined;
}

export function noticeText(
  callId: string,
  state: RemoteMcpTask['state'],
  result?: JsonValue,
): string {
  const data = fields(result);
  const readResult = `Read the full result with status using id ${callId}.`;
  if (state === 'input_required') return `Task requires input. Call ID: ${callId}.`;
  const text =
    state === 'completed'
      ? (completedText(data) ?? `Task completed. ${readResult}`)
      : statusText(state, data);
  if (text.length <= resultPageSize) return text;
  const page = textPage(text, 0, resultPageSize - readResult.length - 2);
  return `${page.text}\n\n${readResult}`;
}

function statusText(state: RemoteMcpTask['state'], data: Record<string, JsonValue>): string {
  const status = state === 'unknown' ? 'Task outcome could not be verified' : `Task ${state}`;
  const message = data['message'] ?? data['reason'];
  const text =
    typeof message === 'string' && message.trim() ? `${status}: ${message}` : `${status}.`;
  // The server's warning against a repeat, which only an unknown outcome carries.
  const { note } = fields(data['data']);
  return state === 'unknown' && typeof note === 'string' ? `${text}\n${note}` : text;
}
