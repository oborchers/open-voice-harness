import { useQuery } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { useState } from 'react';
import { Button, IconButton } from './button';
import type { Ports } from './hooks';
import { settingsQueries } from './settings-queries';

const dismissedKey = 'ovh.update.dismissed';

function Command({ command, env }: { command: string; env: Ports['env'] }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  return (
    <>
      <div className="flex items-center justify-center gap-2">
        <code className="min-w-0 rounded-lg bg-soft px-2 py-1 text-xs wrap-anywhere select-all">
          {command}
        </code>
        <Button
          variant="ghost"
          size="sm"
          aria-label="Copy update command"
          onClick={() =>
            void env.copy(command).then(
              () => setState('copied'),
              () => setState('failed'),
            )
          }
        >
          {state === 'copied' ? 'Copied' : 'Copy'}
        </Button>
      </div>
      {state === 'failed' && (
        <p role="alert" className="text-bad">
          Copying was blocked. Select the text and copy it yourself.
        </p>
      )}
    </>
  );
}

/**
 * A newer release, on the start page only. It lies over the top, so that nothing moves, and
 * gives way to the field while a phone keyboard is open. Dismissed until the next version.
 */
export function UpdateNotice({ ports: { api, env } }: { ports: Ports }) {
  const { data } = useQuery(settingsQueries.updateNotice(api));
  const [dismissed, setDismissed] = useState(() => env.stored(dismissedKey));
  const version = data?.availableVersion;
  if (!version || version === dismissed) return null;
  return (
    <aside aria-label="Update" className="home-hero relative z-10 h-0">
      <div className="absolute inset-x-0 top-0 border-b border-line bg-bg px-3 pb-2 text-center text-sm">
        <p className="flex min-h-11 flex-wrap items-center justify-center gap-x-3 px-10">
          <span className="font-medium">OVH {version} is available</span>
          <a
            href={data.releaseNotesUrl}
            target="_blank"
            rel="noreferrer"
            className="text-muted underline underline-offset-4 hover:text-ink"
          >
            What’s new
          </a>
        </p>
        <p className="text-muted">
          {data.command
            ? 'Run on the computer that runs OVH, then restart:'
            : 'Update OVH on the computer that runs it, the way you installed it.'}
        </p>
        {data.command && <Command key={data.command} command={data.command} env={env} />}
        <div className="absolute top-0 right-1">
          <IconButton
            label="Dismiss update notice"
            onClick={() => {
              env.store(dismissedKey, version);
              setDismissed(version);
            }}
          >
            <X className="size-4" aria-hidden="true" />
          </IconButton>
        </div>
      </div>
    </aside>
  );
}
