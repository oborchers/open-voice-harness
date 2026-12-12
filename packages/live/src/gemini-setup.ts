import type { LiveConnect } from '@ovh/core/contracts';
import { geminiDeclarations } from './gemini-tools';

export function geminiSetup(input: LiveConnect) {
  const declarations = geminiDeclarations(input.tools);
  return {
    setup: {
      model: `models/${input.model}`,
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: { prebuiltVoiceConfig: { voiceName: input.voice } },
          ...(input.language ? { languageCode: input.language } : {}),
        },
      },
      systemInstruction: { parts: [{ text: input.instructions }] },
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      realtimeInputConfig: {
        activityHandling: 'START_OF_ACTIVITY_INTERRUPTS',
        automaticActivityDetection:
          input.interruptionSource === 'local'
            ? { disabled: true }
            : {
                startOfSpeechSensitivity: `START_SENSITIVITY_${(input.startSensitivity ?? 'low').toUpperCase()}`,
                endOfSpeechSensitivity: `END_SENSITIVITY_${(input.endSensitivity ?? 'high').toUpperCase()}`,
                prefixPaddingMs: input.prefixPaddingMs ?? 100,
                silenceDurationMs: input.silenceDurationMs ?? 300,
              },
      },
      ...(declarations.length ? { tools: [{ functionDeclarations: declarations }] } : {}),
    },
  };
}
