import { start } from './index';
import type { LaunchOptions } from './configuration';
import { openBrowser } from '../platform/browser-open';
import { recoverServer, ServerRunning } from '../platform/server-lock';

export async function launch(options: LaunchOptions, open: boolean) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const runtime = start(options);
      return {
        runtime,
        open: () =>
          open
            ? openBrowser(runtime.config.values.server.public_url ?? runtime.url)
            : Promise.resolve(),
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
