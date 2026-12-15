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

function SetupAgent({
  agent,
  locked,
  unlock,
}: {
  agent: CapabilityAgent;
  locked: CapabilitySettings['locked'];
  unlock: Unlock;
}) {
  const { name, configured, detected, runner } = agent;
  const fixed = unlock.busy || locked.includes('agents');
  if (!configured && detected && runner)
    return (
      <Button
        variant="primary"
        disabled={fixed}
        aria-label={`Add agent ${names[name]}`}
        onClick={() => unlock.change({ agents: { [name]: true } })}
      >
        Add agent
      </Button>
    );
  if (configured === 'unlock')
    return (
      <Button
        disabled={fixed}
        aria-label={`Remove agent ${names[name]}`}
        onClick={() => unlock.change({ agents: { [name]: false } })}
      >
        Remove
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
}: {
  name: string;
  agent?: CapabilityAgent | undefined;
  target?: AgentSettingsTarget | undefined;
  locked: CapabilitySettings['locked'];
  unlock: Unlock;
}) {
  const label = agentLabel(name);
  return (
    <li className="space-y-3 border-b border-line py-4 last:border-b-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h4 className="text-sm font-semibold [overflow-wrap:anywhere]">{label}</h4>
          <p className="text-sm text-muted">{status(agent, target)}</p>
        </div>
        {agent && <SetupAgent agent={agent} locked={locked} unlock={unlock} />}
      </div>
      {target && <AgentDetails target={target} label={label} unlock={unlock} />}
      {agent?.configured && (
        <SwitchRow
          label={`Let connected agents hand work to ${label}`}
          detail={
            target?.inheritsHandWork
              ? 'Allows connected programs with submit access to send tasks here. The voice also inherits this setting until you set its own permission above.'
              : 'Allows connected programs that already have submit access to send tasks here.'
          }
          checked={agent.handWork}
          disabled={unlock.busy || locked.includes('handWork')}
          change={(on) => unlock.change({ handWork: { [name]: on } })}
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

function AgentPreference({ settings, unlock }: { settings: CapabilitySettings; unlock: Unlock }) {
  const id = useId();
  const targets = settings.agentTargets?.filter(({ voice }) => voice === 'allowed') ?? [];
  const selected = settings.preferredAgent ?? '';
  if (!targets.length && !selected) return null;
  const unavailable = selected && !targets.some(({ name }) => name === selected);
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
        value={selected}
        onChange={(event) => {
          if (!unlock.busy) unlock.selectAgent(event.currentTarget.value || null);
        }}
      >
        <option value="">Ask which agent to use</option>
        {unavailable && <option value={selected}>{agentLabel(selected)} (unavailable)</option>}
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
}: {
  settings: CapabilitySettings;
  unlock: Unlock;
}) {
  const installed = new Map(settings.agents.map((agent) => [agent.name as string, agent]));
  const targets = new Map(settings.agentTargets?.map((target) => [target.name, target]));
  const entries = new Set([...installed.keys(), ...targets.keys(), ...settings.otherAgents]);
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
      <ul className="mt-2">
        {[...entries].map((name) => (
          <Agent
            key={name}
            name={name}
            agent={installed.get(name)}
            target={targets.get(name)}
            locked={settings.locked}
            unlock={unlock}
          />
        ))}
      </ul>
    </Section>
  );
}
