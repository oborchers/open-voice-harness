import { geminiLiveCapabilities } from './gemini-live';
import { gptLiveCapabilities } from './gpt-live';
import type { LiveSettingsCatalog } from '@ovh/core/contracts';

/** Selection supported by this adapter revision, not the provider's general model catalog. */
export const liveSettingsCatalog: LiveSettingsCatalog[] = [
  {
    interruptionSources: geminiLiveCapabilities.interruptionSources!,
    detectionSettings: geminiLiveCapabilities.detectionSettings!,
    adapter: 'gemini-live',
    label: 'Gemini Live (experimental, speech only)',
    models: ['gemini-4-live'],
    voices: ['Kore'],
    transports: ['websocket'],
  },
  {
    interruptionSources: gptLiveCapabilities.interruptionSources!,
    detectionSettings: gptLiveCapabilities.detectionSettings!,
    adapter: 'gpt-live',
    label: 'OpenAI GPT-Live',
    models: ['gpt-live-1.1'],
    voices: ['nuri', 'juni', 'flitz'],
    transports: ['webrtc', 'websocket'],
  },
  {
    interruptionSources: [],
    detectionSettings: [],
    adapter: 'fake',
    label: 'Offline test adapter',
    models: [],
    voices: [],
    transports: ['websocket'],
  },
];
