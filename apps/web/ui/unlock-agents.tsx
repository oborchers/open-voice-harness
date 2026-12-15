import type { AgentSettingsTarget, CapabilityAgent, CapabilitySettings } from '@ovh/core/contracts';
import { useId } from 'react';
import { Button } from './button';
import { AgentDetails } from './unlock-agent-details';
import { field, Section, SwitchRow } from './unlock-kit';
import type { Unlock } from './unlock-kit';

const names = { claude: 'Claude Code', codex: 'Codex', pi: 'Pi' };

export function agentLabel(name: string): string {
  return Object.hasOwn(names, name) ? names[name as keyof typeof names] : name;
}

function state({ name, configured, detected, runner }: CapabilityAgent): string {
  if (configured === 'unlock') return 'Added';
  if (configured === 'profile') return 'Configured in a settings file';
  if (!detected)
    return `Install ${agentLabel(name)} and make it available on this computer’s PATH.`;
  return runner
    ? 'Program found. Sign-in is unverified.'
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
  const fixed = unlock.busy || locked.includes('agents');
  const adding = addable(agent);
  if (!adding && configured !== 'unlock') return null;
  return (
    <Button
      variant={adding && !onboarding ? 'primary' : 'outline'}
      aria-disabled={fixed}
      className="aria-disabled:cursor-default aria-disabled:opacity-50"
      aria-label={`${adding ? 'Add' : 'Remove'} agent ${names[name]}`}
      onClick={() => {
        if (!fixed) unlock.change({ agents: { [name]: adding } });
      }}
    >
      {adding ? 'Add agent' : 'Remove'}
    </Button>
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

function Agent({
  name,
  agent,
  target,
  locked,
  unlock,
  onboarding,
}: {
  name: string;
  agent?: CapabilityAgent | undefined;
  target?: AgentSettingsTarget | undefined;
  locked: CapabilitySettings['locked'];
  unlock: Unlock;
  onboarding: boolean;
}) {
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
        </div>
        {agent && <SetupAgent {...{ agent, locked, unlock, onboarding }} />}
      </div>
      {target && (
        <AgentDetails target={target} label={label} unlock={unlock} compact={onboarding} />
      )}
      {agent?.configured && (
        <IncomingHandoffs
          agent={agent}
          inherited={target?.inheritsHandWork === true}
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
    </li>
  );
}

function IncomingHandoffs({
  agent,
  inherited,
  locked,
  unlock,
  onboarding,
}: {
  agent: CapabilityAgent;
  inherited: boolean;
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
      detail={
        inherited
          ? 'Allows connected programs with submit access to send tasks here. The voice also inherits this setting until you set its own permission above.'
          : 'Allows connected programs that already have submit access to send tasks here.'
      }
      checked={agent.handWork}
      disabled={unlock.busy || locked}
      change={(on) => unlock.change({ handWork: { [agent.name]: on } })}
    />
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
}: {
  settings: CapabilitySettings;
  unlock: Unlock;
  onboarding?: boolean;
}) {
  const installed = new Map(settings.agents.map((agent) => [agent.name as string, agent]));
  const targets = new Map(settings.agentTargets?.map((target) => [target.name, target]));
  const entries = onboarding
    ? settings.agents
        .filter((agent) => addable(agent) || agent.configured === 'unlock')
        .map(({ name }) => name)
    : [...new Set([...installed.keys(), ...targets.keys(), ...settings.otherAgents])];
  const list = (
    <ul className="mt-2">
      {entries.map((name) => (
        <Agent
          key={name}
          name={name}
          agent={installed.get(name)}
          target={targets.get(name)}
          locked={settings.locked}
          unlock={unlock}
          onboarding={onboarding}
        />
      ))}
    </ul>
  );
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
    </Section>
  );
}
