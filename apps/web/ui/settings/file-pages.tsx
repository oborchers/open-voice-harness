import type { ReactNode } from 'react';
import type { BrowserEffectiveConfig } from '@ovh/core/contracts';
import { UserRound } from 'lucide-react';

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

export function Advanced({ configuration }: { configuration: BrowserEffectiveConfig | undefined }) {
  const file = configuration?.capabilities?.profileFile;
  const paths = file ? [file] : [];
  return (
    <Files
      entries={[
        {
          title: 'Audio and call behaviour',
          detail:
            '[profile.detector], [profile.player], [profile.recovery] and [profile.idle]. Edit call time limits in Models. Imported files keep these sections under layers.',
          paths,
        },
        {
          title: 'Limits',
          detail: 'Attachments, tool time and output limits, budgets and summary limits.',
          paths,
        },
        {
          title: 'Hooks',
          detail: 'Commands that can block a tool call.',
          paths: ['OVH home: hooks.toml', '.ovh/hooks.toml in your project'],
        },
        {
          title: 'Trusted folders and state',
          detail: 'trusted_folders, state_path and the server listeners.',
          paths: ['OVH home: config.toml'],
        },
      ]}
    />
  );
}
