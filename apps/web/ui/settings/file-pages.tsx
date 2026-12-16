import { useState, type ReactNode } from 'react';
import type { BrowserEffectiveConfig } from '@ovh/core/contracts';
import type { BrowserEnv } from '../../platform/browser';
import { UserRound } from 'lucide-react';
import { Button } from '../button';
import { callLimitsPath } from './pages';

export function WorkingFolder({ folder, env }: { folder: string | undefined; env: BrowserEnv }) {
  const [copied, setCopied] = useState<'copied' | 'blocked'>();
  return (
    <section aria-label="Working folder" className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium">Working folder</h3>
        {folder && (
          <Button
            variant="ghost"
            size="sm"
            aria-label="Copy working folder path"
            onClick={() =>
              void env.copy(folder).then(
                () => setCopied('copied'),
                () => setCopied('blocked'),
              )
            }
          >
            Copy path
          </Button>
        )}
      </div>
      {folder ? (
        <code className="block text-sm [overflow-wrap:anywhere] select-all">{folder}</code>
      ) : (
        <p className="text-sm text-muted">The working folder is not available yet.</p>
      )}
      {copied === 'copied' && (
        <p role="status" className="text-sm text-muted">
          Path copied.
        </p>
      )}
      {copied === 'blocked' && (
        <p role="alert" className="text-sm text-bad">
          Copying was blocked. Select the path to copy it manually.
        </p>
      )}
    </section>
  );
}

interface Entry {
  title: string;
  paths: string[];
  detail: string;
}

function Files({ entries, children }: { entries: Entry[]; children?: ReactNode }) {
  return (
    <div className="space-y-4">
      {children}
      <p className="text-sm text-muted">
        Edit these files, then restart OVH. OVH home means ~/.ovh or the folder you supplied with
        <code className="whitespace-nowrap"> --home</code>. Project files count only in a folder you
        trusted with ovh trust.
      </p>
      <ul className="divide-y divide-line rounded-xl border border-line">
        {entries.map(({ title, paths, detail }) => (
          <li key={title} className="space-y-1.5 px-4 py-3.5">
            <p className="text-sm font-medium">{title}</p>
            <p className="text-sm text-muted">{detail}</p>
            {paths.map((path) => (
              <code key={path} className="block text-xs break-all">
                {path}
              </code>
            ))}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Account({
  auth,
  calling,
  signIn,
}: {
  auth: 'none' | 'signed-in' | 'signed-out' | undefined;
  calling: boolean;
  signIn: string;
}) {
  const link = auth === 'signed-in' ? '/auth/session' : signIn;
  return (
    <Files
      entries={[
        {
          title: 'Sign-in and users',
          detail: '[auth] sets the sign-in method, allowed users and session length.',
          paths: ['OVH home: config.toml'],
        },
        {
          title: 'Server address',
          detail: '[server] sets the host, the port and the public address.',
          paths: ['OVH home: config.toml'],
        },
      ]}
    >
      <div className="space-y-2 rounded-xl border border-line px-4 py-3.5 text-sm">
        <p className="font-medium">
          {auth === 'signed-in' && 'Signed in'}
          {auth === 'signed-out' && 'Signed out'}
          {auth === 'none' && 'No sign-in. This server answers on this computer only.'}
          {auth === undefined && 'Checking sign-in…'}
        </p>
        {(auth === 'signed-in' || auth === 'signed-out') && (
          <>
            <a
              className="inline-flex min-h-11 items-center gap-2 text-accent underline"
              href={link}
            >
              <UserRound className="size-4" aria-hidden="true" />
              {auth === 'signed-in' ? 'Manage sign-in' : 'Sign in'}
            </a>
            {calling && <p className="text-warn">Opening this page ends your call.</p>}
          </>
        )}
      </div>
    </Files>
  );
}

export function Advanced({
  configuration,
  navigate,
}: {
  configuration: BrowserEffectiveConfig;
  navigate: (path: string) => void;
}) {
  const file = configuration.capabilities?.profileFile;
  const paths = file ? [file] : [];
  return (
    <Files
      entries={[
        {
          title: 'Audio and call behaviour',
          detail:
            '[profile.detector], [profile.player], [profile.recovery] and [profile.idle]. Imported files keep these sections under layers.',
          paths,
        },
        {
          title: 'Limits',
          detail: 'Attachments, tool time and output limits, budgets and summary limits.',
          paths,
        },
        {
          title: 'Hooks',
          detail:
            'Edit hooks locally because they run commands on the server and can block tool calls.',
          paths: ['OVH home: hooks.toml', '.ovh/hooks.toml in your project'],
        },
        {
          title: 'Trusted folders and state',
          detail:
            'Set trusted_folders, state_path and listeners locally. The server reads them at startup to decide which folders to trust, where to store data and where to listen.',
          paths: ['OVH home: config.toml'],
        },
      ]}
    >
      <a
        href={callLimitsPath}
        className="inline-flex min-h-11 items-center text-sm text-accent underline"
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          navigate(callLimitsPath);
        }}
      >
        Edit call time limits in Models
      </a>
      {!file && (
        <p role="status" className="text-sm text-muted">
          This server does not report the active profile file.
        </p>
      )}
    </Files>
  );
}
