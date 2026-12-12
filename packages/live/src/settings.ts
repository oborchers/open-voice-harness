import type { LiveSettingsCatalog } from '@ovh/core/contracts';

/** Selection supported by this adapter revision, not the provider's general model catalog. */
export const liveSettingsCatalog: LiveSettingsCatalog[] = [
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
