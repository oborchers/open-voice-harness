import type {
  HearingCapture,
  LiveSocketFactory,
  LiveModelCatalogPorts,
  SearchBackend,
  WebRtcProvider,
  LiveAdapter,
  SessionId,
  AudioWelcome,
  RegisteredLiveAdapter,
  Scheduler,
  SummaryTransport,
} from '@ovh/core/contracts';
import type { SecretOptions } from '../platform/secrets';
import type { agentAdmission } from './agent-admission';
import type { LiveRegistry } from './live-registry';
import type { RemoteTaskTiming } from './tools-mcp';
import type { AgentPorts } from './agents';
import type { McpConnections } from './mcp-connections';
import type { configuration } from './configuration';
import { workspaceRules } from './sources';
import { workspaceSkills } from './skill-settings';

export interface RuntimePorts {
  hearingCapture?: HearingCapture | undefined;
  liveDefinitions?: readonly RegisteredLiveAdapter[];
  liveScheduler?: Scheduler;
  remoteTaskTiming?: RemoteTaskTiming;
  liveModelGet?: LiveModelCatalogPorts['get'];
  /** One per server, so settings pages and calls share each provider voice list. */
  voiceCache?: import('./live-voices').VoiceCache;
  releaseFetch?: import('../platform/release-settings').ReleaseFetch;
  /** Looks up coding agent programs on the server's PATH. */
  hasProgram?: (name: string) => boolean;
  preferredAgent?: { name: string | null };
  earconAssets?: AudioWelcome['earconAssets'] | (() => NonNullable<AudioWelcome['earconAssets']>);
  workingSound?: import('../ingress/work-signal').WorkingSoundSetting;
  voiceActivity?: (id: SessionId, active: boolean) => void;
  textModel?: import('@ovh/core/contracts').ModelProvider;
  textModelHttp?: import('@ovh/core/contracts').ModelHttp;
  summaryTransport?: SummaryTransport;
  /** Test seam for the live connection. Adapter extensions use liveDefinitions. */
  live?: (id: SessionId) => LiveAdapter;
  dispatcherModel?: import('@ovh/core/contracts').ModelProvider;
  liveSockets?: LiveSocketFactory;
  /** Test seam for the provider's HTTP requests. */
  liveHttp?: import('@ovh/core/contracts').LiveAdapterPorts['http'];
  webRtc?: WebRtcProvider;
  searchHttp?: import('@ovh/core/contracts').SearchHttp;
  searchBackends?: ReadonlyMap<string, SearchBackend>;
  agents?: AgentPorts;
  secrets?: Omit<SecretOptions, 'home'>;
  mcpConnections?: McpConnections;
}

export type VoiceRuntimePorts = RuntimePorts & {
  liveRegistry: LiveRegistry;
  rules: ReturnType<typeof workspaceRules>;
  skills: ReturnType<typeof workspaceSkills>;
};

export function bindVoicePorts(
  ports: RuntimePorts,
  registry: LiveRegistry,
  admission: ReturnType<typeof agentAdmission>,
  loaded: ReturnType<typeof configuration>,
): VoiceRuntimePorts {
  return {
    ...ports,
    liveRegistry: registry,
    rules: workspaceRules(loaded),
    skills: workspaceSkills(loaded),
    voiceActivity: admission.voice,
    agents: { ...ports.agents, ...admission },
  };
}
