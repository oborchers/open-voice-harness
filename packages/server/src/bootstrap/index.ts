import { version } from '../version';
import { liveRegistry } from './live-registry';
import type { RuntimePorts } from './conversation-runtime';
import { serverLock } from '../platform/server-lock';
import { assertWebBuild } from '../platform/web-build';
import { globalFolder } from '../platform/runtime';
import { audioAccess, closeRuntime, publishListener, startListeners } from './listeners';
import type { ApiOptions } from '../ingress/api';
import { remoteOAuth } from './oauth';
import { discardHearingCapture, startHearingCapture } from '../platform/hearing-capture';
import { bindPolicy, isLoopback } from '../ingress/security';
import { configuration } from './configuration';
import { updatePreviousReleaseFiles } from './previous-release';
import type { LaunchOptions } from './configuration';
import { browserLogin } from './browser';
import { activeRuntime, runtimeRelay } from './active-runtime';
export { createToken, listTokens, revokeToken, rotateToken } from './tokens';
import { workspaceMcpConnections } from './mcp-connections';
import { startTelemetry } from './telemetry';
import { telemetryEndpoint } from '../platform/telemetry';
import { activation } from './runtime/assembly';
import { createVoiceCache } from './live-voices';
import { serverApi } from './runtime/server-api';
import { canvasPreview } from '../platform/canvas-preview';
import { runtimeState } from './runtime/state';
import { runtimeView } from './runtime/view';

export { trust, configuration } from './configuration';
export type { LaunchOptions } from './configuration';

export function start(options: LaunchOptions, ports: RuntimePorts = {}) {
  assertWebBuild();
  const lock = serverLock(options.home ?? globalFolder());
  try {
    updatePreviousReleaseFiles({ ...options, home: lock.home });
    discardHearingCapture(lock.home);
    const shared = { voiceCache: createVoiceCache(ports.liveModelGet), ...ports };
    return startLocked({ ...options, home: lock.home }, shared, lock);
  } catch (error) {
    lock.release();
    throw error;
  }
}
/** What one server keeps for its whole life, whatever configuration is active. */
function serverParts(loaded: ReturnType<typeof configuration>) {
  const preferredAgent: NonNullable<RuntimePorts['preferredAgent']> = { name: null };
  const mcpConnections = workspaceMcpConnections(loaded);
  return { preferredAgent, mcpConnections, canvas: canvasPreview(loaded.home) };
}
function startLocked(
  options: LaunchOptions,
  ports: RuntimePorts,
  lock: ReturnType<typeof serverLock>,
) {
  const loaded = secureConfiguration(options);
  for (const warning of loaded.warnings) console.warn(warning);
  const seconds = localHearingSeconds(loaded.config.values.server, options.hearingCaptureSeconds);
  const registry = liveRegistry(ports.liveDefinitions);
  const state = runtimeState(loaded, options.fresh);
  const { store, browserSessions, retention } = state;
  store.usage.restart();
  const browserAuth = browserLogin(loaded.config.values)(browserSessions);
  const origins = new Set<string>();
  const telemetry = startTelemetry(store, loaded.config.values.server.telemetry, {
    ...ports.secrets,
    home: loaded.home,
  });
  const resources = [telemetry, retention, browserAuth, registry, store];
  const hearingCapture = optionalHearingCapture(loaded.home, seconds);
  const voicePorts = { ...ports, hearingCapture, ...serverParts(loaded) };
  store.workspace.followPreview(voicePorts.canvas.enabled);
  if (voicePorts.canvas.enabled()) store.workspace.canvas.adopt();
  const prepare = activation({
    loaded,
    ports,
    voicePorts,
    state,
    base: () => access.initialApi,
    registry,
    browserAuth,
  });
  const holder = activeRuntime(loaded, { load: () => configuration(options), prepare });
  const access = serverApi(
    options,
    voicePorts,
    { loaded, state, registry, browserAuth, origins },
    holder,
  );
  const { apiOptions, initialApi } = access;
  const lifecycle = installRemoteOAuth(initialApi, state.db, [...resources, hearingCapture]);
  lifecycle.unshift({
    close: () => {
      access.close();
      holder.active()?.close();
    },
  });
  try {
    holder.prepare(loaded)();
  } catch (error) {
    for (const resource of lifecycle) resource?.close();
    throw error;
  }
  const listener = startListeners(
    loaded.config,
    apiOptions,
    lock,
    {
      relay: runtimeRelay(() => holder.active()?.runtimes),
      ...audioAccess(apiOptions, hearingCapture !== undefined, browserAuth),
    },
    lifecycle,
  );
  access.listening(listener.apiUrl ?? listener.url);
  const currentSession = () => apiOptions().conversations?.current() ?? state.session.id;
  const close = closeRuntime(lifecycle, listener, lock, () => {
    store.recordEvent(currentSession(), 'server.stopped', {});
  });
  publishListener(lock, listener, close);
  store.recordEvent(currentSession(), 'server.started', {
    version,
    profile: loaded.config.values.default_profile,
  });
  retention.start();
  return runtimeView({ ...access, active: holder.active, listener, store, apiOptions, close });
}

function optionalHearingCapture(home: string, seconds: number | undefined) {
  return seconds === undefined ? undefined : startHearingCapture(home, seconds);
}

function localHearingSeconds(
  server: ApiOptions['config']['values']['server'],
  seconds: number | undefined,
): number | undefined {
  if (seconds === undefined) return;
  if (!isLoopback(server.host) || server.public_url)
    throw new Error('Hearing capture requires a loopback listener without a public URL');
  if (!Number.isSafeInteger(seconds) || seconds < 0)
    throw new Error('Hearing capture duration must be a nonnegative integer');
  return seconds;
}

function secureConfiguration(options: LaunchOptions) {
  assertWebBuild();
  const loaded = configuration(options);
  bindPolicy(loaded.config.values);
  if (loaded.config.values.server.telemetry)
    telemetryEndpoint(loaded.config.values.server.telemetry);
  return loaded;
}

function installRemoteOAuth(
  options: ApiOptions,
  db: Parameters<typeof remoteOAuth>[2],
  resources: ({ close(): void } | undefined)[],
) {
  try {
    const oauth = remoteOAuth(options.config.values, options.browserAuth, db);
    if (oauth) options.remoteOAuth = oauth;
    return [oauth, ...resources];
  } catch (error) {
    for (const resource of resources) resource?.close();
    throw error;
  }
}
