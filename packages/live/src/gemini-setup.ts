import type { LiveConnect } from '@ovh/core/contracts';
import { geminiDeclarations } from './gemini-tools';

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

export function geminiSetup(input: LiveConnect) {
  const declarations = geminiDeclarations(input.tools);
  const automaticActivityDetection = activityDetection(input);
  const { voice, language } = input;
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
      systemInstruction: { parts: [{ text: input.instructions }] },
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      ...(Object.keys(automaticActivityDetection).length
        ? { realtimeInputConfig: { automaticActivityDetection } }
        : {}),
      ...(declarations.length ? { tools: [{ functionDeclarations: declarations }] } : {}),
    },
  };
}
