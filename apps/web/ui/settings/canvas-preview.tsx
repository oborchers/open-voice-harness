import { useQueryClient } from '@tanstack/react-query';
import type { Api } from '../../platform/api';
import type { BrowserEnv } from '../../platform/browser';
import { useSaveStatus } from '../settings-status';
import { Loaded } from './loaded';
import { saveSetting, settingsQueries } from '../settings-queries';

export function CanvasPreviewSetting({
  api,
  env,
  signIn,
}: {
  api: Api;
  env: BrowserEnv;
  signIn: string;
}) {
  const client = useQueryClient();
  const query = settingsQueries.canvasPreview(api);
  const save = useSaveStatus(env, 'Canvas preview setting could not be saved. Try again.');
  return (
    <Loaded query={query} signIn={signIn}>
      {(settings) => (
        <div className="space-y-1">
          <label className="flex min-h-11 w-fit cursor-pointer items-center gap-3 text-sm font-medium">
            <input
              type="checkbox"
              className="size-4 shrink-0 accent-accent focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent"
              checked={settings.enabled}
              aria-disabled={save.busy}
              aria-describedby="canvas-preview-detail"
              onChange={(event) => {
                if (save.busy) return;
                const enabled = event.currentTarget.checked;
                void save.run(() =>
                  saveSetting(client, query, () => api.saveCanvasPreview({ enabled })),
                );
              }}
            />
            Canvas preview
          </label>
          <p id="canvas-preview-detail" className="text-sm text-muted">
            A page with what waits for your answer. OVH opens it when you start the app. This
            setting applies to everyone using this server.
          </p>
          {save.notice && (
            <p
              role={save.failed ? 'alert' : 'status'}
              className={save.failed ? 'text-sm text-bad' : 'text-sm text-muted'}
            >
              {save.notice}
            </p>
          )}
        </div>
      )}
    </Loaded>
  );
}
