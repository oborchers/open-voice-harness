import { start } from './index';
import type { LaunchOptions } from './configuration';
import { openBrowser } from '../platform/browser-open';
import { recoverServer, ServerRunning } from '../platform/server-lock';
import { isLoopback } from '../ingress/security';

export async function launch(options: LaunchOptions, open: boolean) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const runtime = start(options);
      const { public_url, host, api_scope } = runtime.config.values.server;
      return {
        runtime,
        setupUrl:
          !public_url && isLoopback(host) && api_scope !== 'local'
            ? new URL(runtime.url).origin
            : undefined,
        open: (setupUrl?: string) => {
          const url = setupUrl ?? (open ? (public_url ?? runtime.url) : undefined);
          return url ? openBrowser(url) : Promise.resolve();
        },
      };
    } catch (error) {
      if (!(error instanceof ServerRunning)) throw error;
      if (await recoverServer(error)) continue;
      if (open && error.owner.url) await openBrowser(error.owner.url);
      throw error;
    }
  }
  throw new Error('OVH server ownership changed repeatedly; retry startup');
}
