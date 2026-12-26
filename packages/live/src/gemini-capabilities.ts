import type { LiveCapabilities } from '@ovh/core/contracts';
import { geminiContextLimit } from './gemini-models';

export const geminiLiveCapabilities: LiveCapabilities = {
  detectionSettings: ['startSensitivity', 'endSensitivity', 'prefixPaddingMs', 'silenceDurationMs'],
  duplex: 'full',
  imageInput: false,
  toolMode: 'native',
  protocolRevision: 'ovh.gemini.v2',
  audio: true,
  cancel: 'unsupported',
  resume: 'supported',
  contextInjection: 'unacknowledged',
  contextLimit: geminiContextLimit,
  contextCompression: true,
  autoRollover: 'unsupported',
};
