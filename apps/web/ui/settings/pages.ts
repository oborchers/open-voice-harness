import {
  Activity,
  Bot,
  Cable,
  Gauge,
  KeyRound,
  Mic,
  Monitor,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  UserRound,
  Wrench,
} from 'lucide-react';

export const groups = [
  {
    title: 'Preferences',
    pages: [
      {
        id: 'models',
        label: 'Models',
        icon: Sparkles,
        description: 'Choose the voice and reasoning models, and set call limits.',
        chips: ['This folder and profile', 'Next call', 'Reasoning: next answer'],
      },
      {
        id: 'voice',
        label: 'Voice & audio',
        icon: Mic,
        description: 'How the assistant sounds and listens, and which tones it plays.',
        chips: ['This folder and profile', 'Next call'],
      },
      {
        id: 'personalization',
        label: 'Personalization',
        icon: SlidersHorizontal,
        description: 'Language, instructions, spoken phrases, rules and skills.',
        chips: ['Set in files', 'After restart'],
      },
    ],
  },
  {
    title: 'Connections & permissions',
    pages: [
      {
        id: 'agents',
        label: 'Agents',
        icon: Bot,
        description: 'Coding agents the voice can use, and agents that can talk to you.',
        chips: ['This profile', 'Applies when idle, else press Apply'],
      },
      {
        id: 'tools',
        label: 'Tools',
        icon: Wrench,
        description: 'What the voice may do on this computer, including web search.',
        chips: ['This profile', 'Applies when idle, else press Apply'],
      },
      {
        id: 'mcp',
        label: 'MCP servers',
        icon: Cable,
        description: 'Outside tools your assistant and agents can use.',
        chips: ['Set in files', 'After restart'],
      },
      {
        id: 'approvals',
        label: 'Approvals',
        icon: ShieldCheck,
        description: 'Whether agents ask before they act.',
        chips: ['This folder', 'Immediately'],
      },
      {
        id: 'api-keys',
        label: 'API keys',
        icon: KeyRound,
        description: 'Keys your profile refers to. Saved values are never shown.',
        chips: ['This profile', 'On next use'],
      },
    ],
  },
  {
    title: 'System',
    pages: [
      {
        id: 'device',
        label: 'Device',
        icon: Monitor,
        description: 'Settings for the screen and microphone in front of you.',
        chips: ['This device', 'Immediately'],
      },
      {
        id: 'account',
        label: 'Account & session',
        icon: UserRound,
        description: 'How you are signed in to this server.',
        chips: ['Set in files', 'After restart'],
      },
      {
        id: 'advanced',
        label: 'Advanced',
        icon: Gauge,
        description: 'Timing, audio processing, limits, hooks and the server itself.',
        chips: ['Set in files', 'After restart'],
      },
      {
        id: 'diagnostics',
        label: 'Diagnostics',
        icon: Activity,
        description: 'Read-only values in effect for the next conversation, with their sources.',
        chips: ['Read-only', 'Next call'],
      },
    ],
  },
] as const;

export type Page = (typeof groups)[number]['pages'][number];
export type PageId = Page['id'];

export const root = '/settings';
export const pathOf = (id: PageId) => `${root}/${id}`;

/** undefined outside settings; '' for the list of pages. */
export function sectionOf(path: string): PageId | '' | undefined {
  const [, first, second = ''] = path.split('/');
  if (first !== 'settings') return undefined;
  return (
    groups.flatMap((group): readonly Page[] => group.pages).find(({ id }) => id === second)?.id ??
    ''
  );
}
export const pageOf = (id: PageId): Page =>
  groups.flatMap((group): readonly Page[] => group.pages).find((page) => page.id === id)!;
