import type { CapabilitySettings, CapabilityTool } from '@ovh/core/contracts';
import { useState } from 'react';
import { ConfirmGrant, Section, SwitchRow } from './unlock-kit';
import type { Unlock } from './unlock-kit';

interface Tool {
  name: CapabilityTool;
  label: string;
  detail: string;
  /** Shown before switching on. Read-only tools need none. */
  warning?: string;
}

const groups: { title: string; tools: Tool[] }[] = [
  {
    title: 'Read',
    tools: [
      { name: 'read', label: 'Read files', detail: 'Open any file your account can open.' },
      { name: 'glob', label: 'Find files', detail: 'List files by name pattern.' },
      { name: 'grep', label: 'Search file contents', detail: 'Find text inside files.' },
    ],
  },
  {
    title: 'Web',
    tools: [
      {
        name: 'web_fetch',
        label: 'Fetch web pages',
        detail: 'Download a public page and read it.',
      },
    ],
  },
  {
    title: 'Change files',
    tools: [
      {
        name: 'write',
        label: 'Write files',
        detail: 'Create and overwrite files.',
        warning:
          'The voice can create and overwrite any file your account can write, without asking first.',
      },
      {
        name: 'edit',
        label: 'Edit files',
        detail: 'Replace text in existing files.',
        warning: 'The voice can change any file your account can write, without asking first.',
      },
    ],
  },
  {
    title: 'Shell',
    tools: [
      {
        name: 'bash',
        label: 'Run shell commands',
        detail: 'Run any command, including ones that delete files or use the network.',
        warning:
          'The voice can run any command as you, without asking first. A misheard request can delete data.',
      },
    ],
  },
];

export function UnlockTools({
  settings,
  unlock,
}: {
  settings: CapabilitySettings;
  unlock: Unlock;
}) {
  const [asked, ask] = useState<Tool>();
  const locked = settings.locked.includes('tools');
  const set = (name: CapabilityTool, on: boolean) => unlock.change({ tools: { [name]: on } });
  const on = new Set(settings.tools.filter(({ enabled }) => enabled).map(({ name }) => name));
  return (
    <Section
      title="Tools on this computer"
      intro="Tools run with your account’s permissions and do not ask before each use. Only hooks you configure can block a call."
    >
      {locked && <p className="mb-2 text-sm">Set by this project’s profile. Edit it there.</p>}
      {settings.allTools && (
        <p className="mb-2 text-sm">
          Your profile enables every tool. Switching one off saves an explicit list.
        </p>
      )}
      {groups.map((group) => (
        <div key={group.title} role="group" aria-label={group.title} className="mt-3">
          <h4 className="text-sm font-semibold text-muted">{group.title}</h4>
          {group.tools.map((tool) => (
            <SwitchRow
              key={tool.name}
              label={tool.label}
              detail={tool.detail}
              checked={on.has(tool.name)}
              disabled={unlock.busy || locked}
              change={(next) => (next && tool.warning ? ask(tool) : set(tool.name, next))}
            />
          ))}
        </div>
      ))}
      <ConfirmGrant
        title={`Turn on “${asked?.label}”?`}
        action="Turn on"
        open={asked !== undefined}
        close={() => ask(undefined)}
        confirm={() => {
          set(asked!.name, true);
          ask(undefined);
        }}
      >
        {asked?.warning}
      </ConfirmGrant>
    </Section>
  );
}
