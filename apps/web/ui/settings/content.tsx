import { useState } from 'react';
import type { BrowserEnv } from '../../platform/browser';
import { signInPath } from '../../platform/network';
import type { Api } from '../../platform/api';
import { ApprovalOptions } from '../approval-settings';
import { DeviceOptions } from '../device-options';
import { EarconOptions } from '../earcon-settings';
import { EffectiveConfiguration } from '../effective-configuration';
import type { Ports } from '../hooks';
import { LiveOptions, useLiveSave } from '../live-settings';
import { UnlockPanel } from '../unlock';
import { UnlockAgents } from '../unlock-agents';
import { UnlockConnect } from '../unlock-connect';
import { UnlockSearch } from '../unlock-search';
import { UnlockTools } from '../unlock-tools';
import { ApiKeys } from './api-keys';
import { Account, Advanced, McpServers, Personalization } from './file-pages';
import { Loaded, LoadResult, useLoaded } from './loaded';
import { pathOf, type PageId } from './pages';

export interface ContentProps {
  ports: Ports;
  auth: Awaited<ReturnType<Api['auth']>> | undefined;
  calling: boolean;
  profile: string | undefined;
}

const noDevice = (
  <p className="text-sm text-muted">
    This browser has no device settings. Phones and tablets can keep the screen awake during a call
    and record a call test log here.
  </p>
);

/** Models and Voice edit the same record. Keep their load and save state across navigation. */
export function LiveContent({
  api,
  env,
  page,
  visible,
}: {
  api: Api;
  env: BrowserEnv;
  page: PageId;
  visible: boolean;
}) {
  const part = page === 'models' || page === 'voice' ? page : undefined;
  const active = Boolean(part) && visible;
  const [opened, setOpened] = useState(active);
  if (active && !opened) setOpened(true);
  const loaded = useLoaded(() => api.liveSettings(), opened);
  const changes = useLiveSave(api, env);
  if (!part) return null;
  return (
    <div className={part === 'voice' ? 'mb-8' : undefined}>
      <LoadResult state={loaded} signIn={signInPath(env.route.path())}>
        {(live) => <LiveOptions part={part} initial={live} changes={changes} />}
      </LoadResult>
    </div>
  );
}

export function PageContent({ page, ...props }: ContentProps & { page: PageId }) {
  const { ports } = props;
  const profile = props.profile ?? '<name>';
  const { api, env } = ports;
  const signIn = signInPath(env.route.path());
  const openKeys = () => env.route.replace(pathOf('api-keys'));
  switch (page) {
    case 'models':
      return null;
    case 'voice':
      return (
        <Loaded load={() => api.earconSettings()} signIn={signIn}>
          {(earcons) => <EarconOptions initial={earcons} api={api} env={env} />}
        </Loaded>
      );
    case 'approvals':
      return (
        <Loaded load={() => api.approvalMode()} signIn={signIn}>
          {(mode) => <ApprovalOptions initial={mode} api={api} env={env} />}
        </Loaded>
      );
    case 'agents':
      return (
        <UnlockPanel api={api} openKeys={openKeys}>
          {(settings, unlock) => (
            <>
              <UnlockAgents settings={settings} unlock={unlock} />
              <UnlockConnect settings={settings} unlock={unlock} env={env} />
            </>
          )}
        </UnlockPanel>
      );
    case 'tools':
      return (
        <UnlockPanel api={api} openKeys={openKeys}>
          {(settings, unlock) => (
            <>
              <UnlockTools settings={settings} unlock={unlock} />
              <UnlockSearch settings={settings} unlock={unlock} />
            </>
          )}
        </UnlockPanel>
      );
    case 'api-keys':
      return <ApiKeys api={api} signIn={signIn} />;
    case 'device':
      return ports.device ? <DeviceOptions {...ports.device} env={env} /> : noDevice;
    case 'diagnostics':
      return <EffectiveConfiguration api={api} signIn={signIn} />;
    case 'personalization':
      return <Personalization profile={profile} />;
    case 'mcp':
      return <McpServers profile={profile} />;
    case 'account':
      return <Account auth={props.auth} calling={props.calling} signIn={signIn} />;
    case 'advanced':
      return <Advanced profile={profile} />;
  }
}
