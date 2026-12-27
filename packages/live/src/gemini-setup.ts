import type { LiveConnect } from '@ovh/core/contracts';
import type { GeminiInteractionRequest } from './generated/provider-contracts';
import { geminiDeclarations } from './gemini-tools';
import { quoted } from './protocol';
import { geminiSpeechCode } from './languages';
import { defaultVoice } from './default-voices';

type Generation = NonNullable<GeminiInteractionRequest['generation_config']>;

function detection(input: LiveConnect): Generation['audio_config'] {
  const { startSensitivity, endSensitivity, prefixPaddingMs, silenceDurationMs } = input;
  return {
    ...(startSensitivity === undefined ? {} : { start_of_speech_sensitivity: startSensitivity }),
    ...(endSensitivity === undefined ? {} : { end_of_speech_sensitivity: endSensitivity }),
    ...(prefixPaddingMs === undefined ? {} : { prefix_padding_ms: prefixPaddingMs }),
    ...(silenceDurationMs === undefined ? {} : { silence_duration_ms: silenceDurationMs }),
  };
}

function generation(input: LiveConnect): Generation {
  const voice = input.voice ?? defaultVoice('gemini-live', input.language);
  const language = geminiSpeechCode(input.language);
  const audio = detection(input)!;
  return {
    ...(voice || language
      ? { speech_config: [{ ...(voice ? { voice } : {}), ...(language ? { language } : {}) }] }
      : {}),
    ...(Object.keys(audio).length ? { audio_config: audio } : {}),
  };
}

/**
 * The instructions name the caller's time, but Gemini took the UTC time of the state brief, which
 * follows them. So the caller's time comes once more, after everything else.
 */
function clock(callTime: NonNullable<LiveConnect['callTime']>) {
  const text = `${callTime} That is the time now where the caller is. Give the time now in this zone, never as UTC, and count on from here.`;
  return { type: 'user_input', content: [{ type: 'text', text }] };
}

/** Restored history is silent context. Every record keeps its original role inside. */
function restoration(input: LiveConnect) {
  const briefs = [input.stateBrief, input.summaryBrief, input.historyBrief].flatMap((brief) =>
    brief ? [{ type: 'text', text: quoted(brief) }] : [],
  );
  const turns = input.history.map((item) => ({
    type: 'user_input',
    content: [{ type: 'text', text: JSON.stringify({ history: item }) }],
  }));
  if (briefs.length) {
    const first = turns[0];
    if (first) first.content.unshift(...briefs);
    else turns.push({ type: 'user_input', content: briefs });
  }
  if (input.callTime) turns.push(clock(input.callTime));
  return turns.length ? { input: turns, input_mode: 'silent' as const } : {};
}

export function geminiSetup(input: LiveConnect): GeminiInteractionRequest {
  const tools = geminiDeclarations(input.tools);
  // The boundary speaks of past turns, so a new conversation does without it.
  const resumed = input.history.length || input.summaryBrief || input.historyBrief;
  const instructions = [input.instructions, (resumed && input.historyBoundary) || '']
    .filter((part) => part.trim())
    .join('\n');
  const config = generation(input);
  return {
    model: input.model!,
    store: false,
    ...(instructions ? { system_instruction: instructions } : {}),
    ...(Object.keys(config).length ? { generation_config: config } : {}),
    ...(tools.length ? { tools } : {}),
    ...restoration(input),
  };
}
