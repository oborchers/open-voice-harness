import type { AgentCheck, AgentSettingsTarget } from '@ovh/core/contracts';
import { useState } from 'react';
import { Button } from './button';
import { SwitchRow, type Unlock } from './unlock-kit';

const routes = {
  direct_model_api: 'OVH calls the model API. Your configured API account pays.',
  agent_managed: 'The agent manages model access and any charges.',
  unknown: 'Billing route unverified.',
};

const actions = {
  'follow-up': 'Send a follow-up',
  questions: 'Answer questions',
  permissions: 'Respond to permission requests',
  cancel: 'Request cancellation and see the reported outcome',
  'working-folder': 'Choose a working folder for one task',
};

function CheckConnection({ target, unlock }: { target: AgentSettingsTarget; unlock: Unlock }) {
  const [result, setResult] = useState<AgentCheck>();
  const [busy, setBusy] = useState(false);
  if (!target.check)
    return (
      <p className="text-sm text-muted">
        This adapter has no check that can run without sending work.
      </p>
    );
  const check = () => {
    if (busy || unlock.busy) return;
    setBusy(true);
    setResult(undefined);
    void unlock
      .checkAgent(target.name)
      .then(setResult, () =>
        setResult({
          status: 'failed',
          detail: 'Could not reach OVH. Check that it is running and try again.',
        }),
      )
      .finally(() => setBusy(false));
  };
  return (
    <div className="space-y-2">
      <Button
        aria-disabled={busy || unlock.busy}
        className="aria-disabled:cursor-default aria-disabled:opacity-50"
        onClick={check}
        aria-label={`Check connection for ${target.name}`}
      >
        {busy ? 'Checking…' : 'Check connection'}
      </Button>
      <p
        role="status"
        className={`text-sm ${result?.status === 'failed' ? 'text-bad' : 'text-muted'}`}
      >
        {busy
          ? 'Checking the adapter…'
          : (result?.detail ??
            'Checks the adapter without sending a task or model prompt. The launcher may download the adapter.')}
      </p>
    </div>
  );
}

function VoiceActions({
  target,
  unlock,
  compact,
}: {
  target: AgentSettingsTarget;
  unlock: Unlock;
  compact: boolean;
}) {
  if (target.voice !== 'allowed')
    return (
      <p className="text-sm text-muted">
        {target.voice === 'ask-to-enable'
          ? 'Enable voice handoffs to check and use this agent.'
          : 'The active voice configuration cannot send work to this agent. Check the voice model and the profile tool settings.'}
      </p>
    );
  return (
    <>
      {compact && target.workingFolder && (
        <p className="text-sm text-muted">
          To try it in your next call, name this agent and ask it to read a file in the folder
          above.
        </p>
      )}
      {!compact && target.actions.length > 0 && (
        <div>
          <p className="text-sm font-medium">Available actions</p>
          <ul className="list-disc space-y-0.5 pl-5 text-sm text-muted">
            {target.actions.map((action) => (
              <li key={action}>{actions[action]}</li>
            ))}
          </ul>
        </div>
      )}
      {!compact && (
        <p className="text-sm text-muted">
          {target.recovery === 'reattach'
            ? 'Restart: the adapter can attempt to reconnect. Check the task’s reported state.'
            : 'Restart: OVH cannot reconnect to running tasks on this adapter.'}
        </p>
      )}
      <CheckConnection target={target} unlock={unlock} />
    </>
  );
}

export function AgentDetails({
  target,
  unlock,
  label,
  compact = false,
}: {
  target: AgentSettingsTarget;
  unlock: Unlock;
  label: string;
  compact?: boolean;
}) {
  return (
    <div className="space-y-3 pb-2">
      <dl className="space-y-2 text-sm">
        {!compact && (
          <div>
            <dt className="font-medium">Configuration</dt>
            <dd className="text-muted">{target.source}</dd>
          </div>
        )}
        <div>
          <dt className="font-medium">Billing</dt>
          <dd className="text-muted">{routes[target.executionRoute]}</dd>
        </div>
        {target.workingFolder && (
          <div>
            <dt className="font-medium">Usual working folder</dt>
            <dd className="text-muted">
              <code className="[overflow-wrap:anywhere]">{target.workingFolder}</code>
              {' · '}
              {target.folderSource}
            </dd>
          </div>
        )}
      </dl>
      {target.voiceWork !== undefined && (
        <SwitchRow
          label={`Allow voice handoffs to ${label}`}
          detail={
            target.voiceWorkLocked
              ? 'A project setting controls this permission.'
              : target.inheritsHandWork
                ? 'The voice currently inherits the connected-agent setting. Changing this switch sets a separate voice permission.'
                : 'Allows the local voice dispatcher to submit work to this agent.'
          }
          checked={target.voiceWork}
          disabled={unlock.busy || target.voiceWorkLocked === true}
          change={(on) => unlock.change({ voiceWork: { [target.name]: on } })}
        />
      )}
      <VoiceActions target={target} unlock={unlock} compact={compact} />
    </div>
  );
}
