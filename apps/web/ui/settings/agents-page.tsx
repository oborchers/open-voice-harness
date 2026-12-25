import type { AgentModelList } from '@ovh/core/contracts';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { BrowserEnv } from '../../platform/browser';
import type { Api } from '../../platform/api';
import { AgentModelFields } from '../agent-model-fields';
import { Button } from '../button';
import { useLayer } from '../layers';
import { settingsQueries } from '../settings-queries';
import { UnlockPanel } from '../unlock';
import { AgentAdvanced, AgentRows, agentLabel, UnlockAgents } from '../unlock-agents';
import { pathOf } from './pages';
import { ReadOnlyCapabilities } from './read-only-capabilities';

/** One agent: what it runs with first, everything else under Advanced. */
function AgentPage({
  api,
  name,
  models,
  back,
  advanced,
}: {
  api: Api;
  name: string;
  models: AgentModelList['agents'] | undefined;
  back: () => void;
  advanced?: ReactNode;
}) {
  const entry = models?.find((agent) => agent.name === name);
  return (
    <div className="space-y-4">
      <Button variant="ghost" size="sm" className="-ml-3" autoFocus onClick={back}>
        <ChevronLeft aria-hidden="true" className="size-4" />
        All agents
      </Button>
      <h3 className="text-base font-semibold [overflow-wrap:anywhere]">{agentLabel(name)}</h3>
      {entry ? (
        <AgentModelFields key={name} api={api} entry={entry} />
      ) : (
        <p role="status" className="text-sm text-muted">
          {models ? 'Apply the saved settings to choose a model.' : 'Loading…'}
        </p>
      )}
      {advanced && (
        <details className="border-t border-line">
          <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium">
            Advanced
          </summary>
          <div className="space-y-3 pt-2">{advanced}</div>
        </details>
      )}
    </div>
  );
}

export function AgentsPage({ api, env, signIn }: { api: Api; env: BrowserEnv; signIn: string }) {
  const [open, setOpen] = useState<string>();
  const back = () => setOpen(undefined);
  useLayer(back, open !== undefined);
  const models = useQuery(settingsQueries.agentModels(api)).data?.agents;
  const agent = (advanced?: ReactNode) => (
    <AgentPage api={api} name={open!} models={models} back={back} advanced={advanced} />
  );
  return (
    <>
      {open === undefined && (
        <Button onClick={() => env.route.replace(pathOf('client-access'))}>
          Access to this server
        </Button>
      )}
      <UnlockPanel
        api={api}
        showFile={open === undefined}
        readOnly={
          open === undefined ? (
            <>
              <AgentRows models={models ?? []} open={setOpen} />
              <ReadOnlyCapabilities api={api} page="agents" signIn={signIn} />
            </>
          ) : (
            agent()
          )
        }
      >
        {(settings, unlock) =>
          open === undefined ? (
            <UnlockAgents settings={settings} unlock={unlock} models={models} open={setOpen} />
          ) : (
            agent(<AgentAdvanced name={open} settings={settings} unlock={unlock} />)
          )
        }
      </UnlockPanel>
    </>
  );
}
