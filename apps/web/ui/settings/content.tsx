import type { BrowserEnv } from '../../platform/browser';
import { signInPath } from '../../platform/network';
import type { Api } from '../../platform/api';
import { ApprovalOptions } from '../approval-settings';
import { DeviceOptions } from '../device-options';
import { EarconOptions } from '../earcon-settings';
import { EffectiveConfiguration } from '../effective-configuration';
import type { Ports } from '../hooks';
import type { LivePreferences } from '../live-preferences';
import { LiveOptions } from '../live-settings';
import { UnlockPanel } from '../unlock';
import { UnlockAgents } from '../unlock-agents';
import { UnlockSearch } from '../unlock-search';
import { UnlockTools } from '../unlock-tools';
import { CallLimitOptions } from './call-limits';
import { ApiKeys } from './api-keys';
import { ClientAccess } from './client-access';
import { Account, Advanced, WorkingFolder } from './file-pages';
import { McpServers } from './mcp-servers';
import { Personalization } from './personalization';
import { Loaded, LoadResult } from './loaded';
import { settingsQueries } from '../settings-queries';
import { pathOf, type PageId } from './pages';
import { ReadOnlyCapabilities } from './read-only-capabilities';
import { Updates } from './updates';
import { Button } from '../button';
import type { Theme } from '../setup';
import { ThemeSetting } from './theme-setting';

export interface ContentProps {
  ports: Ports;
  theme: Theme;
  auth: Awaited<ReturnType<Api['auth']>> | undefined;
  calling: boolean;
}

export function LiveContent({
  preferences,
  env,
  page,
  folder,
}: {
  preferences: LivePreferences;
  env: BrowserEnv;
  page: PageId;
  folder: string | undefined;
}) {
  const part = page === 'models' || page === 'voice' ? page : undefined;
  if (!part) return null;
  return (
    <div className={part === 'voice' ? 'mb-8' : undefined}>
      <LoadResult state={preferences.loaded} signIn={signInPath(env.route.path())}>
        {(settings) => (
          <LiveOptions
            part={part}
            settings={settings}
            changes={preferences}
            folder={folder}
            navigate={env.route.go}
          />
        )}
      </LoadResult>
    </div>
  );
}

function AdvancedContent({
  api,
  env,
  folder,
  signIn,
}: {
  api: Api;
  env: BrowserEnv;
  folder: string | undefined;
  signIn: string;
}) {
  return (
    <div className="space-y-5">
      <WorkingFolder folder={folder} env={env} />
      <Loaded query={settingsQueries.effective(api)} signIn={signIn}>
        {(configuration) => <Advanced configuration={configuration} navigate={env.route.replace} />}
      </Loaded>
    </div>
  );
}

function DevicePage({ ports, theme, calling }: ContentProps) {
  return (
    <>
      <ThemeSetting theme={theme} />
      <DeviceOptions {...ports.device} env={ports.env} calling={calling} />
    </>
  );
}

export function PageContent({
  page,
  folder,
  ...props
}: ContentProps & { page: Exclude<PageId, 'cost-warnings'>; folder: string | undefined }) {
  const { ports } = props;
  const { api, env } = ports;
  const signIn = signInPath(env.route.path());
  const openKeys = () => env.route.replace(pathOf('api-keys'));
  switch (page) {
    case 'models':
      return (
        <Loaded query={settingsQueries.callLimits(api)} signIn={signIn}>
          {(limits) => <CallLimitOptions settings={limits} api={api} env={env} />}
        </Loaded>
      );
    case 'voice':
      return (
        <Loaded query={settingsQueries.earcons(api)} signIn={signIn}>
          {(earcons) => <EarconOptions settings={earcons} api={api} env={env} />}
        </Loaded>
      );
    case 'approvals':
      return (
        <Loaded query={settingsQueries.approvalMode(api)} signIn={signIn}>
          {(mode) => <ApprovalOptions mode={mode} api={api} env={env} />}
        </Loaded>
      );
    case 'agents':
      return (
        <>
          <Button onClick={() => env.route.replace(pathOf('client-access'))}>
            Access to this server
          </Button>
          <UnlockPanel
            api={api}
            readOnly={<ReadOnlyCapabilities api={api} page={page} signIn={signIn} />}
          >
            {(settings, unlock) => <UnlockAgents settings={settings} unlock={unlock} />}
          </UnlockPanel>
        </>
      );
    case 'client-access':
      return <ClientAccess api={api} env={env} signIn={signIn} />;
    case 'tools':
      return (
        <UnlockPanel
          api={api}
          readOnly={<ReadOnlyCapabilities api={api} page={page} signIn={signIn} />}
        >
          {(settings, unlock) => (
            <>
              <UnlockTools settings={settings} unlock={unlock} />
              <UnlockSearch settings={settings} unlock={unlock} openKeys={openKeys} />
            </>
          )}
        </UnlockPanel>
      );
    case 'api-keys':
      return <ApiKeys api={api} signIn={signIn} />;
    case 'device':
      return <DevicePage {...props} />;
    case 'diagnostics':
      return <EffectiveConfiguration api={api} signIn={signIn} />;
    case 'personalization':
      return <Personalization api={api} signIn={signIn} />;
    case 'mcp':
      return <McpServers api={api} env={env} calling={props.calling} signIn={signIn} />;
    case 'account':
      return <Account auth={props.auth} calling={props.calling} signIn={signIn} />;
    case 'advanced':
      return <AdvancedContent api={api} env={env} folder={folder} signIn={signIn} />;
    case 'updates':
      return <Updates api={api} env={env} signIn={signIn} />;
  }
}
