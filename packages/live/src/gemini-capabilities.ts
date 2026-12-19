import type { LiveCapabilities } from '@ovh/core/contracts';
import { gemini4LiveContext } from './instruction-budget';

export const geminiLiveCapabilities: LiveCapabilities = {
  interruptionSources: ['provider', 'local'],
  detectionSettings: ['startSensitivity', 'endSensitivity', 'prefixPaddingMs', 'silenceDurationMs'],
  duplex: 'full',
  imageInput: false,
  toolMode: 'native',
  protocolRevision: 'ovh.gemini.v1',
  audio: { encoding: 'pcm16le', sampleRate: 24000, channels: 1 },
  outputSpan: 'unknown',
  cancel: 'unsupported',
  resume: 'supported',
  contextInjection: 'unacknowledged',
  contextLimit: gemini4LiveContext,
  contextCompression: true,
  autoRollover: 'unsupported',
};
