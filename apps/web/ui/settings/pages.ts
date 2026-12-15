import {
  Activity,
  Bot,
  Cable,
  CircleDollarSign,
  Download,
  Gauge,
  KeyRound,
  Mic,
  Monitor,
  Plug,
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
        description: 'Manage models for calls, typed messages, summaries and conversation titles.',
        chips: ['This working folder'],
      },
      {
        id: 'voice',
        label: 'Voice & audio',
        icon: Mic,
        description: 'How the assistant sounds and listens, and which tones it plays.',
        chips: ['Next call'],
      },
      {
        id: 'personalization',
        label: 'Personalization',
        icon: SlidersHorizontal,
        description: 'Rule and skill files for this workspace.',
        chips: ['This folder'],
      },
      {
        id: 'cost-warnings',
        label: 'Cost warnings',
        icon: CircleDollarSign,
        description: 'See direct API costs and choose when to show a warning.',
        chips: [],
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
        description: 'Coding agents the voice can use and which agents may receive incoming work.',
        chips: [],
      },
      {
        id: 'client-access',
        label: 'Access to this server',
        icon: Plug,
        description: 'Manage which clients can use this server’s API and Model Context Protocol.',
        chips: [],
      },
      {
        id: 'tools',
        label: 'Tools',
        icon: Wrench,
        description: 'What the voice may do on this computer, including web search.',
        chips: [],
      },
      {
        id: 'mcp',
        label: 'MCP servers',
        icon: Cable,
        description: 'Outside tools your assistant and agents can use.',
        chips: [],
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
        description: 'See who uses each key, where it is stored, and its check status.',
        chips: ['On next use'],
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
        description: 'Choose and test this browser’s microphone and audio output.',
        chips: ['This browser'],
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
      {
        id: 'updates',
        label: 'Updates',
        icon: Download,
        description:
          'See which version this server is running and whether a newer release is available.',
        chips: [],
      },
    ],
  },
] as const;

export type Page = (typeof groups)[number]['pages'][number];
export type PageId = Page['id'];

export const root = '/settings';
export const pathOf = (id: PageId) => `${root}/${id}`;

const callLimitsSection = 'call-time-limits';
export const callLimitsPath = `${pathOf('models')}?section=${callLimitsSection}`;
export const targetsCallLimits = (search: string) =>
  new URLSearchParams(search).get('section') === callLimitsSection;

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
