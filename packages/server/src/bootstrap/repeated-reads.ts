import type { ExternalEnvelope, JsonValue, LiveAdapter } from '@ovh/core/contracts';

/** A shorter result costs more as a note than it saves. */
const noteworthy = 500;

/**
 * A hosted backend keeps every result of its session. Reading the same state again adds
 * only a note, and a new provider session starts over.
 */
export class RepeatedReads {
  private generation: number | undefined;
  private readonly seen = new Map<string, string>();
  constructor(
    private readonly ports: {
      live: LiveAdapter;
      /** The call changes nothing, so an identical result may be named instead of repeated. */
      reads: ((name: string, input: JsonValue) => boolean) | undefined;
      envelope: (id: string, text: string, source: string) => ExternalEnvelope;
    },
  ) {}

  /** The result itself, or a note when the session already holds the identical one. */
  shorten(
    event: { providerGen: number; callId: string; name: string },
    input: JsonValue,
    result: ExternalEnvelope,
  ): ExternalEnvelope {
    const { live, reads, envelope } = this.ports;
    if (!live.keepsToolResults || !reads?.(event.name, input)) return result;
    if (event.providerGen !== this.generation) this.seen.clear();
    this.generation = event.providerGen;
    const key = JSON.stringify([event.name, input]);
    const repeated = this.seen.get(key) === result.text;
    this.seen.set(key, result.text);
    if (!repeated || result.text.length <= noteworthy || !succeeded(result.text)) return result;
    return envelope(`unchanged:${event.callId}`, note(result.text), `tool:${event.name}`);
  }
}

/** Failures and uncertain outcomes always arrive whole. */
function succeeded(text: string): boolean {
  const { status, result } = JSON.parse(text) as {
    status?: string;
    result?: { isError?: boolean; status?: string } | null;
  };
  return (
    status === 'succeeded' &&
    !result?.isError &&
    !['failed', 'unavailable', 'unknown', 'denied', 'pending', 'input_required'].includes(
      result?.status ?? '',
    )
  );
}

function note(text: string): string {
  const { resultId } = (JSON.parse(text) as { result?: { resultId?: string } }).result ?? {};
  return JSON.stringify({
    status: 'succeeded',
    result: {
      unchanged: true,
      ...(resultId ? { resultId } : {}),
      note: 'Identical to the result of your earlier call with the same arguments.',
    },
  });
}
