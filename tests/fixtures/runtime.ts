import { configuration, start, type LaunchOptions } from '@ovh/server';
import { readLayer, writeLayer } from '../../packages/server/src/platform/runtime';
import { secretStore } from '../../packages/server/src/platform/secrets';
import { parseConfig } from '@ovh/core';
import { geminiStepWindowMs } from '@ovh/live';
import { scheduler } from '../../packages/server/src/platform/provider';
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
  // A Gemini fake brings its HTTP side along. No other test request may reach the provider.
  const offline = () => Promise.reject(new Error('Provider HTTP is not part of this fixture'));
  // The short wait that gathers the calls of one step always runs on the real clock, and shorter,
  // so it does not stretch a scripted call past the other timers of a test.
  const fake = ports.liveSockets as { http?: typeof ports.liveHttp } | undefined;
  const clock = ports.liveScheduler ?? (fake?.http ? scheduler : undefined);
  const liveScheduler: typeof ports.liveScheduler = clock && {
    ...clock,
    after: (ms, work) =>
      ms === geminiStepWindowMs ? scheduler.after(20, work) : clock.after(ms, work),
  };
  // Titles and summaries are on by default. A test model server is local, so block providers.
  const textModelHttp: NonNullable<typeof ports.textModelHttp> = (url, init) =>
    /api\.openai\.com|googleapis\.com/.test(String(url)) ? offline() : fetch(url, init);
  return start(options, {
    ...ports,
    textModelHttp: ports.textModelHttp ?? textModelHttp,
    ...(liveScheduler ? { liveScheduler } : {}),
    liveHttp: fake?.http ?? ports.liveHttp ?? offline,
    ...(webRtc ? { webRtc } : {}),
    secrets: { ...ports.secrets, registry },
  });
}
