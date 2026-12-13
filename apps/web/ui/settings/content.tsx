import type { Api } from '../../platform/api';
import { ApprovalOptions } from '../approval-settings';
import { DeviceOptions } from '../device-options';
import { EarconOptions } from '../earcon-settings';
import { EffectiveConfiguration } from '../effective-configuration';
import type { Ports } from '../hooks';
import { LiveOptions } from '../live-settings';
import { UnlockPanel } from '../unlock';
import { UnlockAgents } from '../unlock-agents';
import { UnlockConnect } from '../unlock-connect';
import { UnlockSearch } from '../unlock-search';
import { UnlockTools } from '../unlock-tools';
import { ApiKeys } from './api-keys';
import { Account, Advanced, McpServers, Personalization } from './file-pages';
import { Loaded } from './loaded';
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

export function PageContent({ page, ...props }: ContentProps & { page: PageId }) {
  const { ports } = props;
  const profile = props.profile ?? '<name>';
  const { api, env } = ports;
  const openKeys = () => env.route.replace(pathOf('api-keys'));
  switch (page) {
    case 'models':
      return (
        <Loaded load={() => api.liveSettings()}>
          {(live) => <LiveOptions part="models" initial={live} api={api} env={env} />}
        </Loaded>
      );
    case 'voice':
      return (
        <div className="space-y-8">
          <Loaded load={() => api.liveSettings()}>
            {(live) => <LiveOptions part="voice" initial={live} api={api} env={env} />}
          </Loaded>
          <Loaded load={() => api.earconSettings()}>
            {(earcons) => <EarconOptions initial={earcons} api={api} env={env} />}
          </Loaded>
        </div>
      );
    case 'approvals':
      return (
        <Loaded load={() => api.approvalMode()}>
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
      return <ApiKeys api={api} />;
    case 'device':
      return ports.device ? <DeviceOptions {...ports.device} env={env} /> : noDevice;
    case 'diagnostics':
      return <EffectiveConfiguration api={api} />;
    case 'personalization':
      return <Personalization profile={profile} />;
    case 'mcp':
      return <McpServers profile={profile} />;
    case 'account':
      return <Account auth={props.auth} calling={props.calling} />;
    case 'advanced':
      return <Advanced profile={profile} />;
  }
}
