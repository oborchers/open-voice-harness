import type { Store, Tokens, Messages } from '@ovh/core';
import type {
  EffectiveConfig,
  BrowserEffectiveConfig,
  PublicConfig,
  SessionId,
  AgentEvent,
  RequestAnswer,
  ApprovalSettings,
  ResolvedLive,
} from '@ovh/core/contracts';
import type { BrowserAuth } from './browser-auth';
import type { ConversationInputControl } from './conversation-input-api';
import type { ConversationControl } from './conversation-api';
import type { AgentJobs } from './mcp-jobs';
import type { RequestIdentity, RemoteOAuth } from './credentials';
import type { ListenerAccess } from './access';
import type { SetupControl } from './setup';
import type { CapabilityControl } from './capabilities';
import type { DisplayedCallControl } from './call-api';
import type { SourceSettingsControl } from './source-settings';
import type { BrowserPreferences } from './browser-preferences';

export interface ApiOptions extends BrowserPreferences {
  access?: ListenerAccess;
  setup?: SetupControl;
  capabilities?: CapabilityControl;
  mcpSettings?: (request: Request, identity: RequestIdentity, peer?: string) => Promise<Response>;
  setupOnly?: boolean;
  store: Store;
  conversations?: ConversationControl;
  searchYield?: () => Promise<void>;
  conversationInputs?: ConversationInputControl;
  endCall?: (owner?: string) => boolean;
  displayedCall?: DisplayedCallControl;
  tokens: Tokens;
  watchToken?: (valid: () => boolean, expired: () => void) => () => void;
  config: EffectiveConfig;
  publicConfig?: () => PublicConfig;
  browserEffectiveConfig?: () => BrowserEffectiveConfig;
  sourceSettings?: () => SourceSettingsControl;
  resolveLive?(): Pick<ResolvedLive, 'transport'>;
  sessionId: SessionId;
  origins: Set<string>;
  openapi: object;
  messages?: Messages;
  jobs?: AgentJobs;
  mcp?: (request: Request, identity: RequestIdentity) => Promise<Response>;
  remoteOAuth?: RemoteOAuth;
  agentEvents?: (event: AgentEvent, sender: string) => void;
  requestAnswer?: (answer: RequestAnswer) => Promise<RequestAnswer>;
  liveSettings?: {
    get(
      includeCatalog?: boolean,
      refresh?: boolean,
    ): Promise<import('@ovh/core/contracts').LiveSettings>;
    set(
      value: import('@ovh/core/contracts').LiveSettingsInput,
      includeCatalog?: boolean,
    ): Promise<import('@ovh/core/contracts').LiveSettings>;
  };
  approvals?: { get(): ApprovalSettings; set(value: ApprovalSettings): ApprovalSettings };
  browserAuth?: BrowserAuth;
  settings?: (
    request: Request,
    peer?: string,
    valid?: () => boolean,
  ) => Promise<Response | undefined>;
  assets?: (request: Request) => Promise<Response | undefined>;
}
