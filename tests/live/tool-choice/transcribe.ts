/** A second opinion on recorded audio, independent of the provider that spoke it. */
import type { Utterance } from './cases';

const transcriptionModel = 'gpt-4o-mini-transcribe';
export const transcriptionKey = 'OPENAI_API_KEY';

/**
 * The most one transcription costs: every started minute of the recording at the list estimate of
 * 0.003 USD, from https://developers.openai.com/api/docs/pricing, checked 2026-12-26.
 */
export const transcriptionUsd = (samples: number, rate: number): number =>
  Math.ceil(samples / rate / 60) * 0.003;

export type Transcribe = (
  wave: Uint8Array<ArrayBuffer>,
  language: Utterance['language'],
) => Promise<string>;

export const openaiTranscribe =
  (key: () => string | undefined, send: typeof fetch = fetch): Transcribe =>
  async (wave, language) => {
    const form = new FormData();
    form.set('model', transcriptionModel);
    form.set('language', language);
    form.set('file', new Blob([wave], { type: 'audio/wav' }), 'answer.wav');
    const response = await send('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key()}` },
      body: form,
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) throw new Error(`Transcription failed with HTTP ${response.status}`);
    return ((await response.json()) as { text: string }).text;
  };
