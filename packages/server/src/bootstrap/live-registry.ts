import type {
  LiveAdapterInput,
  RegisteredLiveAdapter,
  RuntimeConfig,
  Scheduler,
} from '@ovh/core/contracts';
import { liveAdapterDefinitions } from '@ovh/live';
import { scheduler } from '../platform/provider';

type Profile = RuntimeConfig['profile'];

export function liveRegistry(
  extra: readonly RegisteredLiveAdapter[] = [],
  timers: Scheduler = scheduler,
) {
  const definitions = new Map<string, RegisteredLiveAdapter>();
  for (const definition of [...liveAdapterDefinitions(timers), ...extra]) {
    const { id } = definition.descriptor;
    if (definitions.has(id)) throw new Error(`Duplicate Live adapter: ${id}`);
    definitions.set(id, definition);
  }
  return {
    resolveLive(profile: Profile) {
      const definition = definitions.get(profile.live.adapter);
      if (!definition) throw new Error('Unknown Live adapter');
      return definition.select(profileSelection(profile));
    },
    close() {
      for (const definition of definitions.values()) definition.close?.();
    },
  };
}

export type LiveRegistry = ReturnType<typeof liveRegistry>;

// DR-1249 (Profil, Schlüssel-Slots, Einstellungen und generische Oberfläche des Open Voice
// Harness auf den Adaptervertrag umstellen) replaces shared profile key defaults with slots.
export function profileKeyEnvironment(profile: Profile): string {
  return profile.api_key?.startsWith('env:')
    ? profile.api_key.slice(4)
    : profile.live.adapter === 'gemini-live'
      ? 'GEMINI_API_KEY'
      : 'OPENAI_API_KEY';
}

// Remove this profile mapping in DR-1249 (Profil, Schlüssel-Slots, Einstellungen und
// generische Oberfläche des Open Voice Harness auf den Adaptervertrag umstellen).
function profileSelection(profile: Profile): LiveAdapterInput {
  const {
    transport,
    delegation,
    confirmationTimeoutSeconds,
    contextLimit,
    interruptionSource,
    startSensitivity,
    endSensitivity,
    prefixPaddingMs,
    silenceDurationMs,
  } = profile.live;
  return {
    hasPrompt: Boolean(profile.prompt),
    transport,
    contextLimit,
    idle: profile.idle,
    localDetector: profile.detector,
    renewalMinSeconds: profile.recovery?.renewalMinSeconds,
    detection: {
      ...(interruptionSource === undefined ? {} : { interruptionSource }),
      ...(startSensitivity === undefined ? {} : { startSensitivity }),
      ...(endSensitivity === undefined ? {} : { endSensitivity }),
      ...(prefixPaddingMs === undefined ? {} : { prefixPaddingMs }),
      ...(silenceDurationMs === undefined ? {} : { silenceDurationMs }),
    },
    connection: {
      ...(profile.model ? { model: profile.model } : {}),
      ...(profile.voice ? { voice: profile.voice } : {}),
      ...(profile.dispatcher_model ? { backendModel: profile.dispatcher_model } : {}),
      ...(delegation ? { delegation } : {}),
      ...(confirmationTimeoutSeconds === undefined ? {} : { confirmationTimeoutSeconds }),
    },
  };
}
