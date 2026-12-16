import type { LiveConnect } from '@ovh/core/contracts';
import { geminiDeclarations } from './gemini-tools';
import { quoted } from './protocol';
import { geminiSpeechCode } from './languages';

function activityDetection(input: LiveConnect) {
  if (input.interruptionSource === 'local') return { disabled: true };
  const { startSensitivity, endSensitivity, prefixPaddingMs, silenceDurationMs } = input;
  return {
    ...(startSensitivity === undefined
      ? {}
      : { startOfSpeechSensitivity: `START_SENSITIVITY_${startSensitivity.toUpperCase()}` }),
    ...(endSensitivity === undefined
      ? {}
      : { endOfSpeechSensitivity: `END_SENSITIVITY_${endSensitivity.toUpperCase()}` }),
    ...(prefixPaddingMs === undefined ? {} : { prefixPaddingMs }),
    ...(silenceDurationMs === undefined ? {} : { silenceDurationMs }),
  };
}

export function geminiSetup(input: LiveConnect, handle?: string) {
  const declarations = geminiDeclarations(input.tools, input.model);
  const automaticActivityDetection = activityDetection(input);
  const { voice } = input;
  const language = geminiSpeechCode(input.language);
  const parts = [
    ...(input.instructions.trim() ? [{ text: input.instructions }] : []),
    ...(!handle && input.historyBoundary ? [{ text: input.historyBoundary }] : []),
  ];
  return {
    setup: {
      model: `models/${input.model}`,
      generationConfig: {
        responseModalities: ['AUDIO'],
        ...(voice || language
          ? {
              speechConfig: {
                ...(voice ? { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } : {}),
                ...(language ? { languageCode: language } : {}),
              },
            }
          : {}),
      },
      ...(parts.length ? { systemInstruction: { parts } } : {}),
      sessionResumption: handle ? { handle } : {},
      contextWindowCompression: { slidingWindow: {} },
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      ...(Object.keys(automaticActivityDetection).length
        ? { realtimeInputConfig: { automaticActivityDetection } }
        : {}),
      ...(declarations.length ? { tools: [{ functionDeclarations: declarations }] } : {}),
    },
  };
}

export function geminiRestoration(input: LiveConnect) {
  const parts = [input.stateBrief, input.summaryBrief, input.historyBrief].flatMap((brief) =>
    brief ? [{ text: quoted(brief) }] : [],
  );
  const turns = input.history.map((item) => ({
    role: item.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: JSON.stringify({ history: item }) }],
  }));
  if (parts.length) {
    const first = turns[0];
    if (first?.role === 'user') first.parts.unshift(...parts);
    else turns.unshift({ role: 'user', parts });
  }
  return turns.length ? { clientContent: { turns, turnComplete: false } } : undefined;
}
