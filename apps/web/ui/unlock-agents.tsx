import type {
  AgentModelEntry,
  AgentSettingsTarget,
  CapabilityAgent,
  CapabilitySettings,
} from '@ovh/core/contracts';
import { ChevronRight } from 'lucide-react';
import { useId } from 'react';
import { Button } from './button';
import { effortLabel } from './effort-label';
import { AgentDetails } from './unlock-agent-details';
import { field, Section, SwitchRow } from './unlock-kit';
import type { Unlock } from './unlock-kit';

/** What the list of addable agents calls each one, and where its maker explains the install. */
const known: Record<CapabilityAgent['name'], { label: string; site?: string; found?: string }> = {
  claude: { label: 'Claude Code', site: 'https://code.claude.com/docs/en/setup' },
  codex: { label: 'Codex', site: 'https://learn.chatgpt.com/docs/codex/cli' },
  pi: { label: 'Pi', site: 'https://pi.dev/' },
  opencode: {
    label: 'OpenCode',
    site: 'https://opencode.ai/',
    found: 'Without a sign-in or key, tasks run on OpenCode’s own free models.',
  },
  goose: {
    label: 'Goose',
    site: 'https://goose-docs.ai/',
    found: 'It starts only with a provider and a model set up in Goose.',
  },
  desk: { label: 'Running session' },
};

/** A session that already runs, such as at the desk. Nothing is installed or started for it. */
export const sessionAgent = 'desk' satisfies CapabilityAgent['name'];

export function agentLabel(name: string): string {
  return Object.hasOwn(known, name) ? known[name as keyof typeof known].label : name;
}

/** An agent of the list that this computer does not have yet. */
function missing(agent: CapabilityAgent | undefined): agent is CapabilityAgent {
  return agent !== undefined && !agent.configured && !agent.detected;
}

function state({ name, configured, detected, runner }: CapabilityAgent): string {
  if (configured === 'unlock') return 'Added';
  if (configured === 'profile') return 'Configured in a settings file';
  if (name === sessionAgent) return 'Hand tasks to a session that is already running.';
  if (!detected)
    return `Install ${agentLabel(name)} and make it available on this computer’s PATH.`;
  return runner
    ? `Program found. ${known[name].found ?? 'Sign-in is unverified.'}`
    : 'Program found. Install Node.js for npx, then restart OVH.';
}

function addable({ configured, detected, runner }: CapabilityAgent): boolean {
  return !configured && detected && runner;
}

function SetupAgent({
  agent,
  locked,
  unlock,
  onboarding,
}: {
  agent: CapabilityAgent;
  locked: CapabilitySettings['locked'];
  unlock: Unlock;
  onboarding: boolean;
}) {
  const { name, configured } = agent;
  const reason = useId();
  const adding = addable(agent);
  if (!adding && configured !== 'unlock') return null;
  const blocked = adding ? undefined : agent.removalBlocked;
  const fixed = unlock.busy || locked.includes('agents') || blocked !== undefined;
  return (
    <>
      <Button
        variant={adding && !onboarding ? 'primary' : 'outline'}
        aria-disabled={fixed}
        aria-describedby={blocked ? reason : undefined}
        className="aria-disabled:cursor-default aria-disabled:opacity-50"
        aria-label={`${adding ? 'Add' : 'Remove'} agent ${agentLabel(name)}`}
        onClick={() => {
          if (!fixed) unlock.change({ agents: { [name]: adding } });
        }}
      >
        {adding ? 'Add agent' : 'Remove'}
      </Button>
      {blocked && (
        <p id={reason} className="w-full text-sm text-warn [overflow-wrap:anywhere]">
          {blocked}
        </p>
      )}
    </>
  );
}

/** What the list says about an agent: what it runs with, or why it cannot yet. */
function summary(entry: AgentModelEntry | undefined, agent: CapabilityAgent | undefined): string {
  if (agent?.name === sessionAgent) return 'A running session takes its tasks';
  if (entry?.kind === 'choice') {
    const { model, modelName, effort } = entry.preference;
    const name = model ? (modelName ?? model) : 'Default model';
    return effort ? `${name} · ${effortLabel(effort)}` : name;
  }
  if (entry?.kind === 'fixed') return entry.fixedModel!;
  if (entry) return 'No model choice';
  return agent ? state(agent) : 'Configured in a settings file';
}

function Row({ name, line, open }: { name: string; line: string; open: (name: string) => void }) {
  return (
    <li className="border-b border-line last:border-b-0">
      <button
        type="button"
        className="flex min-h-16 w-full cursor-pointer items-center justify-between gap-3 py-2 text-left"
        onClick={() => open(name)}
      >
        <span className="min-w-0">
          <span className="block text-sm font-semibold [overflow-wrap:anywhere]">
            {agentLabel(name)}
          </span>
          <span className="block truncate text-sm text-muted">{line}</span>
        </span>
        <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted" />
      </button>
    </li>
  );
}

/** The agents of a server whose other settings this browser may only read. */
export function AgentRows({
  models,
  open,
}: {
  models: AgentModelEntry[];
  open: (name: string) => void;
}) {
  return (
    <ul>
      {models.map((entry) => (
        <Row key={entry.name} name={entry.name} line={summary(entry, undefined)} open={open} />
      ))}
    </ul>
  );
}

function status(
  agent: CapabilityAgent | undefined,
  target: AgentSettingsTarget | undefined,
): string {
  if (target?.voice === 'allowed') return 'Voice handoffs allowed';
  if (agent) return state(agent);
  return 'Configured in a settings file';
}

interface AgentProps {
  name: string;
  agent?: CapabilityAgent | undefined;
  target?: AgentSettingsTarget | undefined;
  locked: CapabilitySettings['locked'];
  unlock: Unlock;
  onboarding: boolean;
}

function Agent(props: AgentProps) {
  const { name, agent, target, locked, unlock, onboarding } = props;
  const label = agentLabel(name);
  return (
    <li className="space-y-3 border-b border-line py-4 last:border-b-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          {onboarding ? (
            <h2 className="font-semibold">{label}</h2>
          ) : (
            <h4 className="text-sm font-semibold [overflow-wrap:anywhere]">{label}</h4>
          )}
          <p className="text-sm text-muted">{status(agent, target)}</p>
          {missing(agent) && <VendorLink agent={agent} />}
        </div>
        {agent && <SetupAgent {...{ agent, locked, unlock, onboarding }} />}
      </div>
      <AgentControls {...props} />
    </li>
  );
}

function VendorLink({ agent }: { agent: CapabilityAgent }) {
  const { label, site } = known[agent.name];
  return (
    <a
      className="inline-flex min-h-11 items-center text-sm text-accent underline"
      href={site}
      target="_blank"
      rel="noreferrer"
      aria-label={`Get ${label} (opens in a new tab)`}
    >
      Get {label}
    </a>
  );
}

/** Agents that are not installed stay out of the way until asked for. */
function MoreAgents({ children }: { children: React.ReactNode[] }) {
  if (!children.length) return null;
  return (
    <details>
      <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium">More agents</summary>
      <ul>{children}</ul>
    </details>
  );
}

function AgentControls({ agent, target, locked, unlock, onboarding }: AgentProps) {
  return (
    <>
      {target && <AgentDetails target={target} unlock={unlock} compact={onboarding} />}
      {agent?.configured && (
        <IncomingHandoffs
          agent={agent}
          locked={locked.includes('handWork')}
          unlock={unlock}
          onboarding={onboarding}
        />
      )}
      {!agent && target && (
        <p className="text-sm text-muted">
          Connected programs with submit access {target.handWork ? 'can' : 'cannot'} hand off to
          this agent. This permission comes from configuration.
        </p>
      )}
    </>
  );
}

function IncomingHandoffs({
  agent,
  locked,
  unlock,
  onboarding,
}: {
  agent: CapabilityAgent;
  locked: boolean;
  unlock: Unlock;
  onboarding: boolean;
}) {
  if (onboarding)
    return (
      <p className="text-sm text-muted">
        {agent.handWork
          ? 'Connected programs with submit access can send work to this agent.'
          : 'Incoming handoffs from connected programs are off for this agent.'}
      </p>
    );
  return (
    <SwitchRow
      label={`Let connected agents hand work to ${agentLabel(agent.name)}`}
      detail="Allows connected programs that already have submit access to send tasks here."
      checked={agent.handWork}
      disabled={unlock.busy || locked}
      change={(on) => unlock.change({ handWork: { [agent.name]: on } })}
    />
  );
}

/** Everything about one agent apart from its model. */
export function AgentAdvanced({
  name,
  settings,
  unlock,
}: {
  name: string;
  settings: CapabilitySettings;
  unlock: Unlock;
}) {
  const agent = settings.agents.find((item) => item.name === name);
  const target = settings.agentTargets?.find((item) => item.name === name);
  return (
    <>
      <p className="text-sm text-muted">{status(agent, target)}</p>
      <AgentControls
        name={name}
        agent={agent}
        target={target}
        locked={settings.locked}
        unlock={unlock}
        onboarding={false}
      />
      {agent && <SetupAgent {...{ agent, locked: settings.locked, unlock, onboarding: false }} />}
    </>
  );
}

function AgentPreference({ settings, unlock }: { settings: CapabilitySettings; unlock: Unlock }) {
  const id = useId();
  const targets = settings.agentTargets?.filter(({ voice }) => voice === 'allowed') ?? [];
  if (!targets.length) return null;
  return (
    <div className="max-w-md space-y-2">
      <label htmlFor={id} className="block text-sm font-medium">
        Default agent for new work
      </label>
      <select
        id={id}
        aria-describedby={`${id}-detail`}
        className={field}
        aria-disabled={unlock.busy}
        value={settings.preferredAgent ?? ''}
        onChange={(event) => {
          if (!unlock.busy) unlock.selectAgent(event.currentTarget.value || null);
        }}
      >
        <option value="">Ask which agent to use</option>
        {targets.map(({ name }) => (
          <option key={name} value={name}>
            {agentLabel(name)}
          </option>
        ))}
      </select>
      <p id={`${id}-detail`} className="text-sm text-muted">
        Used until OVH restarts. Name another agent in the conversation to use it for that task.
      </p>
    </div>
  );
}

export function UnlockAgents({
  settings,
  unlock,
  onboarding = false,
  models,
  open,
}: {
  settings: CapabilitySettings;
  unlock: Unlock;
  onboarding?: boolean;
  models?: AgentModelEntry[] | undefined;
  /** Opens the page of one agent. */
  open?: (name: string) => void;
}) {
  const installed = new Map(settings.agents.map((agent) => [agent.name as string, agent]));
  const targets = new Map(settings.agentTargets?.map((target) => [target.name, target]));
  const entries = onboarding
    ? settings.agents
        // A running session needs a token, which only Settings offer.
        .filter((agent) => agent.name !== sessionAgent)
        .filter((agent) => addable(agent) || agent.configured === 'unlock')
        .map(({ name }) => name)
    : [...new Set([...installed.keys(), ...targets.keys(), ...settings.otherAgents])];
  const entry = (name: string) => {
    const agent = installed.get(name);
    const target = targets.get(name);
    const added = agent ? agent.configured !== undefined : true;
    if (!onboarding && open && added)
      return (
        <Row
          key={name}
          name={name}
          line={summary(
            models?.find((item) => item.name === name),
            agent,
          )}
          open={open}
        />
      );
    return (
      <Agent key={name} {...{ name, agent, target, locked: settings.locked, unlock, onboarding }} />
    );
  };
  const absent = (name: string) => missing(installed.get(name)) && !targets.has(name);
  const list = <ul className="mt-2">{entries.filter((name) => !absent(name)).map(entry)}</ul>;
  if (onboarding)
    return (
      <>
        <p className="text-sm text-muted">
          {entries.length
            ? 'Sign in to your agent in a terminal on the computer running Open Voice Harness. Your Approvals setting and the agent’s own permissions apply.'
            : 'No compatible coding agents with a launcher were found.'}
        </p>
        {settings.locked.includes('agents') && (
          <p className="mt-2 text-sm text-muted">
            A project setting controls which agents are added.
          </p>
        )}
        {entries.length > 0 && list}
        <AgentPreference settings={settings} unlock={unlock} />
      </>
    );
  return (
    <Section
      title="Coding agents"
      intro="Sign in to local agents in your terminal. Agents follow the Approvals setting and their own permission rules."
    >
      <AgentPreference settings={settings} unlock={unlock} />
      {targets.size > 0 && (
        <p className="mt-4 text-sm text-muted">
          Hanging up leaves agent work in its conversation. If the agent connection is lost, check
          the task status before assuming work is still running. A local task keeps the folder saved
          at submission, including a one-time folder choice.
        </p>
      )}
      {list}
      <MoreAgents>{entries.filter(absent).map(entry)}</MoreAgents>
    </Section>
  );
}
