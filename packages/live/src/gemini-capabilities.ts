import type { LiveCapabilities } from '@ovh/core/contracts';
import { geminiContextLimit } from './gemini-models';

export const geminiLiveCapabilities: LiveCapabilities = {
  interruptionSources: ['provider'],
  detectionSettings: ['startSensitivity', 'endSensitivity', 'prefixPaddingMs', 'silenceDurationMs'],
  duplex: 'full',
  imageInput: false,
  toolMode: 'native',
  protocolRevision: 'ovh.gemini.v2',
  audio: { encoding: 'pcm16le', sampleRate: 24000, channels: 1 },
  outputSpan: 'unknown',
  cancel: 'unsupported',
  resume: 'supported',
  contextInjection: 'unacknowledged',
  contextLimit: geminiContextLimit,
  contextCompression: true,
  autoRollover: 'unsupported',
};
