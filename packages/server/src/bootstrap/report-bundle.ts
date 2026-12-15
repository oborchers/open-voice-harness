import { configuration, type LaunchOptions } from './configuration';
import type { SessionReport } from '../ingress/report';
import { configuredLiveSettings } from './live-settings';
import { liveRegistry } from './live-registry';
import {
  dispatcherSecrets,
  liveSecrets,
  searchSecrets,
  summarySecrets,
  workspaceSecrets,
} from './secrets';
import { doctor } from './doctor';
import { version } from '../version';
import { writeBundle } from '../platform/report-bundle';
import { rememberDiagnosticSecret } from '../platform/diagnostic-secrets';
import { environment } from '../platform/runtime';

/** Collect state for one session and current settings. Doctor checks connectivity and model access. */
export async function exportDiagnosticBundle(
  options: LaunchOptions,
  report: SessionReport,
  directory: string,
): Promise<void> {
  if (!report.sessionId) throw new Error('No session in report');
  const loaded = configuration(options);
  const registry = liveRegistry();
  try {
    configuredLiveSettings(loaded, registry);
    await loadBundleCredentials(loaded, registry);
    writeBundle(
      directory,
      { path: loaded.statePath, session: report.sessionId },
      {
        version: { version, sessionId: report.sessionId },
        config: loaded.config,
        doctor: await doctor(options),
        report,
      },
    );
  } finally {
    registry.close();
  }
}

async function loadBundleCredentials(
  loaded: ReturnType<typeof configuration>,
  registry: ReturnType<typeof liveRegistry>,
): Promise<void> {
  const { profile, auth } = loaded.config.values;
  if (auth.token_env) rememberDiagnosticSecret(environment(auth.token_env));
  const options = workspaceSecrets(loaded);
  const groups = [
    ...registry.definitions.map(({ descriptor }) => liveSecrets(profile, descriptor, options)),
    dispatcherSecrets(profile, options),
    searchSecrets(profile, options),
    summarySecrets(profile, options),
  ];
  for (const group of groups)
    for (const slot of group.entries.values()) {
      try {
        await slot.open().get(slot.name);
      } catch {
        // A missing credential store is diagnosed by doctor.
      }
    }
}
