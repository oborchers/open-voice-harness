import type { ReactNode } from 'react';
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
        There is nothing to change here yet. Edit these files, then restart OVH. ~/.ovh is your OVH
        home, which the <code className="whitespace-nowrap">--home</code> option moves. Project
        files count only in a folder you trusted with ovh trust.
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

/** The trusted project file overrides the one in the OVH home. */
const profileFiles = (profile: string) => [
  `~/.ovh/profiles/${profile}/profile.toml`,
  `.ovh/profiles/${profile}/profile.toml in your project`,
];

export function Personalization({ profile }: { profile: string }) {
  return (
    <Files
      entries={[
        {
          title: 'Language and instructions',
          detail:
            'language, prompt, backend_prompt and the spoken phrases under [profile.strings].',
          paths: profileFiles(profile),
        },
        {
          title: 'Rules',
          detail: 'Instructions that apply to every conversation.',
          paths: ['~/.ovh/AGENTS.md', 'AGENTS.md or CLAUDE.md in your project'],
        },
        {
          title: 'Skills',
          detail: 'One folder per skill.',
          paths: ['~/.ovh/skills/<name>/SKILL.md', '.ovh/skills/<name>/SKILL.md in your project'],
        },
      ]}
    />
  );
}

export function McpServers({ profile }: { profile: string }) {
  return (
    <Files
      entries={[
        {
          title: 'Servers',
          detail: 'Declare each server under [servers.<name>], over HTTP or as a command.',
          paths: ['~/.ovh/mcp.toml', '.ovh/mcp.toml in your project'],
        },
        {
          title: 'Selection',
          detail: 'mcp_servers in your profile names the servers to use.',
          paths: profileFiles(profile),
        },
        {
          title: 'Status and sign-in',
          detail: 'Run these in a terminal on the computer that runs OVH.',
          paths: ['ovh mcp list', 'ovh mcp login <server>'],
        },
      ]}
    />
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
          paths: ['~/.ovh/config.toml'],
        },
        {
          title: 'Server address',
          detail: '[server] sets the host, the port and the public address.',
          paths: ['~/.ovh/config.toml'],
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

export function Advanced({ profile }: { profile: string }) {
  return (
    <Files
      entries={[
        {
          title: 'Audio and call behaviour',
          detail: '[profile.detector], [profile.player], [profile.recovery] and [profile.idle].',
          paths: profileFiles(profile),
        },
        {
          title: 'Limits',
          detail: 'Attachments, tool time and output limits, budgets and summary limits.',
          paths: profileFiles(profile),
        },
        {
          title: 'Hooks',
          detail: 'Commands that can block a tool call.',
          paths: ['~/.ovh/hooks.toml', '.ovh/hooks.toml in your project'],
        },
        {
          title: 'Trusted folders and state',
          detail: 'trusted_folders, state_path and the server listeners.',
          paths: ['~/.ovh/config.toml'],
        },
      ]}
    />
  );
}
