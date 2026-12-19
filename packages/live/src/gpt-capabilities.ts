import type { LiveCapabilities, LiveTransport, LiveModelMetadata } from '@ovh/core/contracts';
import { gptStartupInstructionBudget } from './instruction-budget';

export const gptCallRejectedMessage =
  'OpenAI rejected the call. Check Settings > API keys. If your account has no access to GPT-Live 1.2, select GPT-Live 1.1 in Settings > Models.';

const pricedGptModel = 'gpt-live-1.1';
export const gptLiveTransports = ['webrtc', 'websocket'] as const;
// Models documented for the Live Sessions endpoint, including its sideband.
// Both transports support Responses session.update on these models.
export const gptLiveModels = [
  { value: 'gpt-live-1.2', label: 'GPT-Live 1.2', transports: gptLiveTransports },
  { value: pricedGptModel, label: 'GPT-Live 1.1', transports: gptLiveTransports },
  { value: 'gpt-live-1', label: 'GPT-Live 1', transports: gptLiveTransports },
] as const;

export function gptDelegationUpdateSupported(model: string | undefined, transport: LiveTransport) {
  return gptLiveModels.some((row) => row.value === model && row.transports.includes(transport));
}
export const gptPriceVersion = '2026-12-11';
export const gptActiveUsdPerMinute = 0.05;
// Audio-only rates, checked against https://developers.openai.com/api/docs/pricing.
function gptModelPrice(model: string | undefined) {
  if (model !== pricedGptModel && model !== 'gpt-live-1.2') return;
  return {
    version: model === pricedGptModel ? gptPriceVersion : '2026-12-19',
    source: 'https://developers.openai.com/api/docs/pricing#live-session-duration',
    activeUsdPerMinute: gptActiveUsdPerMinute,
    standbyUsdPerMinute: 0.02,
  };
}
export function gptModelMetadata(model: string): LiveModelMetadata {
  const price = gptModelPrice(model);
  return {
    ...(price
      ? {
          pricing: {
            usdPerMinute: price.activeUsdPerMinute,
            version: price.version,
            source: price.source,
          },
        }
      : {}),
    ...(model === 'gpt-live-1.2'
      ? {
          rejectionMessage: gptCallRejectedMessage,
          unlistedMessage:
            'Your account does not list GPT-Live 1.2. Select GPT-Live 1.1 in Settings > Models.',
          initialFallback: {
            model: 'gpt-live-1.1',
            warning:
              'Your account does not list GPT-Live 1.2. Using GPT-Live 1.1; you can change this in Settings.',
          },
        }
      : {}),
  };
}
export const gptLiveCapabilities: LiveCapabilities = {
  interruptionSources: ['local'],
  detectionSettings: ['startSensitivity'],
  duplex: 'full',
  imageInput: false,
  toolMode: 'responses',
  protocolRevision: 'live.primary.2026-12-11',
  audio: { encoding: 'pcm16le', sampleRate: 24000, channels: 1 },
  outputSpan: 'unknown',
  cancel: 'unsupported',
  resume: 'unsupported',
  typedInput: 'acknowledged',
  contextLimit: 128000,
  instructionLimit: gptStartupInstructionBudget,
  autoRollover: 'supported',
  idleCapabilities: {
    activeBilling: { currency: 'USD', perMinute: gptActiveUsdPerMinute, roundingSeconds: 1 },
    standby: 'unverified',
    speechWake: 'unverified',
    messageWake: 'unverified',
    reopen: 'supported',
    restoration: 'history',
    initializationSeconds: null,
  },
};
