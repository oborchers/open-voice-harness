import type { AgentModelList, CapabilitySettings } from '@ovh/core/contracts';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { BrowserEnv } from '../../platform/browser';
import type { Api } from '../../platform/api';
import { AgentKeys } from '../agent-keys';
import { AgentModelFields } from '../agent-model-fields';
import { Button } from '../button';
import { useLayer } from '../layers';
import { settingsQueries } from '../settings-queries';
import { UnlockPanel } from '../unlock';
import { SessionAgent } from '../session-agent';
import { AgentAdvanced, AgentRows, agentLabel, sessionAgent, UnlockAgents } from '../unlock-agents';
import { pathOf } from './pages';
import { ReadOnlyCapabilities } from './read-only-capabilities';

/** One agent: what it runs with first, everything else under Advanced. */
function AgentPage({
  api,
  name,
  models,
  unread,
  back,
  advanced,
  session,
}: {
  api: Api;
  name: string;
  models: AgentModelList['agents'] | undefined;
  /** Shown while the saved choices are not here. */
  unread: ReactNode;
  back: () => void;
  advanced?: ReactNode;
  /** Replaces the model choice for a running session, which OVH does not start. */
  session?: ReactNode;
}) {
  const entry = models?.find((agent) => agent.name === name);
  return (
    <div className="space-y-4">
      <Button variant="ghost" size="sm" className="-ml-3" autoFocus onClick={back}>
        <ChevronLeft aria-hidden="true" className="size-4" />
        All agents
      </Button>
      <h3 className="text-base font-semibold [overflow-wrap:anywhere]">{agentLabel(name)}</h3>
      {session ? (
        session
      ) : entry ? (
        <AgentModelFields key={name} api={api} entry={entry} />
      ) : models ? (
        <p role="status" className="text-sm text-muted">
          Apply the saved settings to choose a model.
        </p>
      ) : (
        unread
      )}
      {entry?.kind === 'choice' && <AgentKeys key={`keys of ${name}`} api={api} entry={entry} />}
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
  const query = useQuery(settingsQueries.agentModels(api));
  const models = query.data?.agents;
  const unread = query.isError ? (
    <div className="space-y-2">
      <p role="alert" className="text-sm text-bad">
        Couldn’t load the agent settings.
      </p>
      <Button onClick={() => void query.refetch()}>Try again</Button>
    </div>
  ) : (
    <p role="status" className="text-sm text-muted">
      Loading…
    </p>
  );
  const agent = (advanced?: ReactNode, session?: ReactNode) => (
    <AgentPage {...{ api, models, unread, back, advanced, session }} name={open!} />
  );
  const sessionPage = (settings: CapabilitySettings) => {
    const session = open === sessionAgent && settings.agents.find(({ name }) => name === open);
    if (!session) return;
    if (session.configured) return <SessionAgent api={api} env={env} settings={settings} />;
    return <p className="text-sm text-muted">Not added. Add it under Advanced.</p>;
  };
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
              {models ? <AgentRows models={models} open={setOpen} /> : unread}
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
            agent(
              <AgentAdvanced name={open} settings={settings} unlock={unlock} />,
              sessionPage(settings),
            )
          )
        }
      </UnlockPanel>
    </>
  );
}
