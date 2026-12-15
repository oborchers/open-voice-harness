import { useEffect, useRef, useState } from 'react';
import type { CapabilityChange, McpToolPermissions } from '@ovh/core/contracts';
import { ApiError, type Api } from '../../platform/api';
import { Button } from '../button';
import { useConnectionForm } from './mcp-connection-form';

type Grants = NonNullable<CapabilityChange['tools']>;
const permissionLabels = {
  discover: 'Discover and reload catalogs',
  call: 'Call discovered tools',
  result: 'Read further result pages',
  tasks: 'Read tool task status and outcomes',
} as const;
const permissionText = {
  allowed: 'Allowed',
  missing: 'Permission needed',
  pending: 'Saved, waiting to apply',
  unavailable: 'Unavailable on this voice route',
};

function additions(
  { discover, call, result, tasks }: McpToolPermissions,
  includeCalls: boolean,
): Grants {
  return {
    ...(discover === 'missing' && { mcp_discover: true }),
    ...(call === 'missing' && includeCalls && { mcp_call: true }),
    ...(result === 'missing' &&
      (discover === 'allowed' || call === 'allowed') && { mcp_result: true }),
    ...(tasks === 'missing' && call === 'allowed' && { mcp_tasks: true }),
  };
}

function usePermissionSave(api: Api, refresh: () => void) {
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  async function save(after: () => void, tools?: Grants) {
    setWorking(true);
    setError('');
    try {
      if (tools) await api.changeCapabilities({ tools });
      else await api.applyCapabilities();
      after();
    } catch (reason) {
      setError(
        reason instanceof ApiError && reason.reason
          ? reason.reason
          : 'Could not update tool permissions.',
      );
    } finally {
      setWorking(false);
      refresh();
    }
  }
  return { working, error, save };
}

export function McpPermissions({
  api,
  permissions,
  canManage,
  selected,
  refresh,
}: {
  api: Api;
  permissions: McpToolPermissions;
  canManage: boolean;
  selected: string[];
  refresh: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const change = usePermissionSave(api, refresh);
  const { discover, call, result, tasks, locked, busy } = permissions;
  const pending = [discover, call, result, tasks].includes('pending');
  const missing = Object.keys(additions(permissions, true));
  return (
    <section
      id="mcp-tool-permissions"
      aria-labelledby="mcp-permissions-title"
      className="space-y-2 border-t border-line pt-4 text-sm"
    >
      <h3 id="mcp-permissions-title" className="font-medium" ref={heading} tabIndex={-1}>
        Tool permissions
      </h3>
      <dl className="space-y-1">
        {(Object.keys(permissionLabels) as (keyof typeof permissionLabels)[]).map((name) => (
          <div className="flex flex-wrap gap-x-2" key={name}>
            <dt>{permissionLabels[name]}</dt>
            <dd className="text-muted">{permissionText[permissions[name]]}</dd>
          </div>
        ))}
      </dl>
      {canManage && locked && missing.length > 0 && (
        <p className="text-muted">
          The tool allowlist is controlled by configuration files. Add{' '}
          <code>{missing.join(', ')}</code> to the effective <code>profile.tools.enabled</code>{' '}
          list.
        </p>
      )}
      {canManage && missing.length > 0 && !locked && selected.length > 0 && (
        <GrantControls
          permissions={permissions}
          selected={selected}
          working={change.working}
          grant={(tools, close) =>
            void change.save(() => {
              close();
              heading.current?.focus();
            }, tools)
          }
        />
      )}
      {canManage && pending && (
        <>
          <p role="status" className="text-muted">
            {busy
              ? `${busy} Apply saved permissions when it finishes.`
              : 'Apply saved permissions before starting the next call.'}
          </p>
          <Button
            disabled={change.working || Boolean(busy)}
            onClick={() => void change.save(() => heading.current?.focus())}
          >
            Apply saved permissions
          </Button>
        </>
      )}
      {change.error && (
        <p role="alert" className="text-bad">
          {change.error}
        </p>
      )}
    </section>
  );
}

function GrantControls({
  permissions,
  selected,
  working,
  grant,
}: {
  permissions: McpToolPermissions;
  selected: string[];
  working: boolean;
  grant: (tools: Grants, close: () => void) => void;
}) {
  const review = useConnectionForm();
  const summary = useRef<HTMLParagraphElement>(null);
  const [includeCalls, setIncludeCalls] = useState(true);
  useEffect(() => {
    if (review.open) summary.current?.focus();
  }, [review.open]);
  const tools = additions(permissions, includeCalls);
  if (!review.open)
    return (
      <Button
        ref={review.trigger}
        disabled={working}
        onClick={() => {
          setIncludeCalls(true);
          review.show();
        }}
      >
        Review tool permissions
      </Button>
    );
  return (
    <div className="space-y-2 rounded-lg border border-line p-3">
      <p ref={summary} tabIndex={-1} className="text-muted">
        These permissions apply to all selected servers.
        {permissions.scope === 'profile' &&
          ' They also apply in other working folders using this profile.'}
      </p>
      <p className="break-words">Selected here: {selected.join(', ')}</p>
      <GrantSummary
        permissions={permissions}
        tools={tools}
        includeCalls={includeCalls}
        setIncludeCalls={setIncludeCalls}
      />
      <p className="text-muted">
        {permissions.busy
          ? 'Save now, then apply when the current work finishes.'
          : 'Applies when saved. Start a new call to use the added permissions.'}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          disabled={working}
          onClick={() => grant(tools, () => review.close(false))}
        >
          {working ? 'Saving…' : 'Save permissions'}
        </Button>
        <Button disabled={working} onClick={() => review.close()}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function GrantSummary({
  permissions,
  tools,
  includeCalls,
  setIncludeCalls,
}: {
  permissions: McpToolPermissions;
  tools: Grants;
  includeCalls: boolean;
  setIncludeCalls: (value: boolean) => void;
}) {
  const { mcp_discover: discovery, mcp_call: calls, mcp_result: result, mcp_tasks: tasks } = tools;
  return (
    <>
      {discovery && <p>Allow seeing selected servers and loading their tool lists.</p>}
      {permissions.call === 'missing' &&
        (discovery ? (
          <label className="flex min-h-11 items-center gap-2">
            <input
              type="checkbox"
              checked={includeCalls}
              onChange={(event) => setIncludeCalls(event.target.checked)}
            />
            Allow calling discovered tools
          </label>
        ) : (
          <p>Allow calling discovered tools.</p>
        ))}
      {(result || discovery || calls) && (
        <p>Allow reading further pages of long catalogs and tool results.</p>
      )}
      {(tasks || calls) && <p>Allow reading tool task status and outcomes.</p>}
    </>
  );
}
