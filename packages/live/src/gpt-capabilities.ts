import type { LiveCapabilities } from '@ovh/core/contracts';
import { gptStartupInstructionBudget } from './instruction-budget';

export const pricedGptModel = 'gpt-live-1.1';
export const gptPriceVersion = '2026-12-11';
export const gptActiveUsdPerMinute = 0.05;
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
