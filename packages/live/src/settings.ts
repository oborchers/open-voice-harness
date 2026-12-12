import type { LiveSettingsCatalog } from '@ovh/core/contracts';

/** Selection supported by this adapter revision, not the provider's general model catalog. */
export const liveSettingsCatalog: LiveSettingsCatalog[] = [
  {
    adapter: 'gemini-live',
    label: 'Gemini Live (experimental, speech only)',
    models: ['gemini-4-live'],
    voices: ['Kore'],
    transports: ['websocket'],
  },
  {
    adapter: 'gpt-live',
    label: 'OpenAI GPT-Live',
    models: ['gpt-live-1.1'],
    voices: ['nuri', 'juni', 'flitz'],
    transports: ['webrtc', 'websocket'],
  },
  {
    adapter: 'fake',
    label: 'Offline test adapter',
    models: [],
    voices: [],
    transports: ['websocket'],
  },
];
