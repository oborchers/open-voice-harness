import { configuration, start, type LaunchOptions } from '@ovh/server';
import { readLayer, writeLayer } from '../../packages/server/src/platform/runtime';
import { secretStore } from '../../packages/server/src/platform/secrets';
import { parseConfig } from '@ovh/core';
import { socketWebRtc } from './rtc-provider';

export function useFakeProfile(options: LaunchOptions): void {
  const { config, home } = configuration(options);
  if (config.values.profile.live.adapter) return;
  const path = `${home}/config.toml`;
  const layer = parseConfig(readLayer(path) ?? { config_version: 1 });
  layer.profile = { ...layer.profile, live: { ...layer.profile?.live, adapter: 'fake' } };
  writeLayer(path, layer);
}

export function startTestRuntime(options: LaunchOptions, ports: NonNullable<Parameters<typeof start>[1]> = {}) {
  useFakeProfile(options);
  if (!(ports.liveSockets || ports.webRtc)) return start(options, ports);

  // The replacement transports own authentication. Use synthetic values for their default slots.
  const registry = new Map(ports.secrets?.registry);
  if (!registry.has('env')) {
    const env = secretStore('env', { home: options.home ?? '.' });
    registry.set('env', {
      get(name) {
        if (name === 'OPENAI_API_KEY' || name === 'GEMINI_API_KEY')
          return Promise.resolve('fixture-live-credential');
        return env.get(name);
      },
      set: env.set.bind(env),
    });
  }
  // A GPT-Live socket fake serves WebRTC calls too: it becomes the media signaling and sideband.
  const webRtc = ports.webRtc ?? (ports.liveSockets && socketWebRtc(ports.liveSockets));
  return start(options, {
    ...ports,
    ...(webRtc ? { webRtc } : {}),
    secrets: { ...ports.secrets, registry },
  });
}
