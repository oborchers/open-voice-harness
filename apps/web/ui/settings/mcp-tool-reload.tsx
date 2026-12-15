import { useState } from 'react';
import type { McpReloadedTool, McpToolReload } from '@ovh/core/contracts';
import { ApiError, type Api } from '../../platform/api';

type Catalog = Extract<McpToolReload, { status: 'ready' }>;

export function useToolReload(api: Api, server: string) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<McpToolReload>();
  const [catalog, setCatalog] = useState<Catalog>();
  const [unavailable, setUnavailable] = useState(false);
  async function reload() {
    if (busy) return;
    setBusy(true);
    setUnavailable(false);
    setResult(undefined);
    try {
      const reply = await api.mcpReloadTools(server);
      setResult(reply);
      if (reply.status === 'ready') setCatalog(reply);
    } catch (error) {
      setUnavailable(error instanceof ApiError && error.status === 404);
      setResult({ status: 'failed' });
    } finally {
      setBusy(false);
    }
  }
  return { busy, result, catalog, unavailable, reload };
}

const failures = {
  failed: 'Could not reload tools. Try again.',
  'needs-auth': 'Sign in to this server, then reload its tools.',
  denied: 'The current tool permissions deny discovery for this server.',
};

const directAvailability = {
  'current-call': 'Direct in this call',
  sent: 'Direct update sent to this call',
  'next-call': 'Direct next call',
  unavailable: '',
};
const genericAvailability = {
  'current-call': 'Via mcp_call in this call',
  'next-call': 'Via mcp_call next call',
  unavailable: '',
};

function ToolAvailability({ tool }: { tool: McpReloadedTool }) {
  const paths = [directAvailability[tool.direct], genericAvailability[tool.generic]].filter(
    Boolean,
  );
  return (
    <li className="space-y-0.5">
      <code className="block [overflow-wrap:anywhere]" title={tool.qualifiedName}>
        {tool.name}
      </code>
      <span className="block text-muted">{paths.join(' · ') || 'Unavailable to voice'}</span>
    </li>
  );
}

const changes = { added: 'Added', removed: 'Removed', updated: 'Updated' } as const;
const directUpdates = {
  unchanged: '',
  'current-call': 'Direct tools updated in this call.',
  sent: 'Direct tools sent to this call. The provider has not confirmed the update.',
  'next-call': 'Direct tool changes will be available on the next call.',
};

function CatalogChanges({ catalog }: { catalog: Catalog }) {
  const changed = Object.entries(changes).filter(
    ([key]) => catalog[key as keyof typeof changes].length,
  );
  return (
    <div role="status" className="space-y-1">
      <p className="font-medium text-accent">Tools reloaded.</p>
      {changed.length ? (
        changed.map(([key, label]) => (
          <p key={key} className="[overflow-wrap:anywhere]">
            {label}{' '}
            {catalog[key as keyof typeof changes].map((name, index) => (
              <code key={name}>
                {index ? ', ' : ''}
                {name}
              </code>
            ))}
          </p>
        ))
      ) : (
        <p>No changes to the tool list.</p>
      )}
      {catalog.directUpdate !== 'unchanged' && <p>{directUpdates[catalog.directUpdate]}</p>}
      {catalog.directUpdate === 'unchanged' &&
        catalog.tools.some(
          ({ direct, generic }) => direct === 'next-call' || generic === 'next-call',
        ) && <p>Some tools are available starting with the next call.</p>}
    </div>
  );
}

export function ToolReloadFeedback({
  busy,
  result,
  catalog,
  unavailable,
}: ReturnType<typeof useToolReload>) {
  if (!busy && !result && !catalog) return null;
  const failure =
    result && result.status in failures ? failures[result.status as keyof typeof failures] : '';
  return (
    <div className="w-full min-w-0 space-y-2 border-t border-line pt-3 text-sm">
      {busy && (
        <p role="status" className="text-muted">
          Reloading tools…
        </p>
      )}
      {result?.status === 'announcement-required' && (
        <p role="status" className="[overflow-wrap:anywhere]">
          Reloading starts <code>{result.command}</code>. Select Reload Tools again to continue.
        </p>
      )}
      {failure && (
        <p role="alert" className="text-bad">
          {unavailable ? 'This server is unavailable in the active profile.' : failure}
          {catalog && ' Showing tools from the last successful reload.'}
        </p>
      )}
      {result?.status === 'ready' && <CatalogChanges catalog={result} />}
      {catalog && <CatalogDetails tools={catalog.tools} />}
    </div>
  );
}

function CatalogDetails({ tools }: { tools: McpReloadedTool[] }) {
  if (!tools.length) return <p className="text-muted">This server lists no enabled tools.</p>;
  return (
    <details>
      <summary className="min-h-11 cursor-pointer py-3 text-muted hover:text-ink">
        {tools.length} {tools.length === 1 ? 'tool' : 'tools'} at last reload
      </summary>
      <ul className="space-y-2 pl-3">
        {tools.map((tool) => (
          <ToolAvailability key={tool.qualifiedName} tool={tool} />
        ))}
      </ul>
    </details>
  );
}
