import type { Store } from '@ovh/core';
import type { TelemetryConfig } from '@ovh/core/contracts';
import { telemetryExporter } from '../platform/telemetry';
import type { SecretOptions } from '../platform/secrets';
import { TelemetryWork } from './telemetry-work';

const subscriptions = new WeakMap<Store, { close(): void }>();

/** One listener per Store, independent of selected conversation and call presence. */
export function startTelemetry(
  store: Store,
  config: TelemetryConfig | undefined,
  secrets: SecretOptions,
  create: typeof telemetryExporter = telemetryExporter,
) {
  if (config?.enabled !== true) return;
  const existing = subscriptions.get(store);
  if (existing) return existing;
  const exporter = create(config, secrets);
  const work = new TelemetryWork(store, exporter);
  const unsubscribe = store.subscribe((event) => {
    try {
      work.observe(event);
    } catch {
      exporter.loss();
    }
  });
  const handle = {
    close() {
      unsubscribe();
      subscriptions.delete(store);
      work.close();
      exporter.close();
    },
  };
  subscriptions.set(store, handle);
  return handle;
}
