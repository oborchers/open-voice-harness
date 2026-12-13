import type { CapabilityAgent, CapabilitySettings } from '@ovh/core/contracts';
import { Button } from './button';
import { Section, SwitchRow } from './unlock-kit';
import type { Unlock } from './unlock-kit';

const names = { claude: 'Claude Code', codex: 'Codex', pi: 'Pi' };

export function agentLabel(name: string): string {
  return Object.hasOwn(names, name) ? names[name as keyof typeof names] : name;
}

function state({ configured, detected, runner }: CapabilityAgent): string {
  if (configured === 'unlock') return 'Added';
  if (configured === 'profile') return 'Added in your profile file';
  if (!detected) return 'Not found on this computer';
  return runner ? 'Found on this computer' : 'Needs Node.js (npx), which was not found';
}

function Agent({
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
  return (
    <li className="border-b border-line py-3 last:border-b-0">
      <div className="flex min-h-11 items-center justify-between gap-4">
        <div className="min-w-0">
          <p className="text-sm font-medium">{names[name]}</p>
          <p className="text-sm text-muted">{state(agent)}</p>
        </div>
        {!configured && detected && runner && (
          <Button
            variant="primary"
            size="sm"
            disabled={fixed}
            aria-label={`Add agent ${names[name]}`}
            onClick={() => unlock.change({ agents: { [name]: true } })}
          >
            Add agent
          </Button>
        )}
        {configured === 'unlock' && (
          <Button
            variant="outline"
            size="sm"
            disabled={fixed}
            aria-label={`Remove agent ${names[name]}`}
            onClick={() => unlock.change({ agents: { [name]: false } })}
          >
            Remove
          </Button>
        )}
      </div>
      {configured && (
        <SwitchRow
          label={`Let connected agents hand work to ${names[name]}`}
          detail="A coding agent connected below can send it tasks, if that connection may hand over work. If your profile lets a second model run the voice’s tools, the voice needs this switch too."
          checked={agent.handWork}
          disabled={unlock.busy || locked.includes('handWork')}
          change={(on) => unlock.change({ handWork: { [name]: on } })}
        />
      )}
    </li>
  );
}

export function UnlockAgents({
  settings,
  unlock,
}: {
  settings: CapabilitySettings;
  unlock: Unlock;
}) {
  return (
    <Section
      title="Coding agents"
      intro="The voice can give tasks to these. They work in the folder OVH was started in, follow the Approvals setting and keep their own permission rules. Sign in to each one in your terminal first. The first task downloads its adapter."
    >
      <ul>
        {settings.agents.map((agent) => (
          <Agent key={agent.name} agent={agent} locked={settings.locked} unlock={unlock} />
        ))}
      </ul>
      {settings.otherAgents.length > 0 && (
        <p className="mt-2 text-sm text-muted">
          Also configured in your profile: {settings.otherAgents.join(', ')}
        </p>
      )}
    </Section>
  );
}
