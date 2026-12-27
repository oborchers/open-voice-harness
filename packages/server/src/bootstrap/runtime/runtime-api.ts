import type { Store } from '@ovh/core';
import { InputError } from '@ovh/core/contracts';
import type { ApiOptions } from '../../ingress/api';
import type { BrowserAuth } from '../../ingress/browser-auth';
import type { AgentJobs } from '../../ingress/mcp-jobs';
import type { AgentMailbox } from '../../ingress/mailbox-api';
import type { ClientArtifacts } from '../../ingress/artifact-client';
import type { ClientFiles } from '../../ingress/file-client';
import { handleMcp } from '../../ingress/mcp';
import type { RequestIdentity } from '../../ingress/credentials';
import type { AttachmentFiles } from '../../platform/attachments';
import type { configuredEarcons } from '../../platform/earcon-assets';
import { digest, identity } from '../../platform/runtime';
import type { configuration } from '../configuration';
import type { VoiceRuntimePorts } from '../conversation-runtime';
import type { conversationRuntimes } from '../conversation-runtimes';
import type { configuredLiveSettings } from '../live-settings';
import { conversationInputs } from '../conversation-inputs';
import { publicConfig } from '../public-config';
import { browserEffectiveConfig } from '../browser-effective-config';
import {
  announcedSources,
  approvalSettings,
  auditedSettings,
  settingsEvents,
} from '../config-audit';
import { liveSelectionChanges } from '../live-selection-changes';
import { browserPages } from '../secret-settings';
import type { createOwnedRuntime } from './owned-runtime';

export interface BrowserResources {
  browserAuth: BrowserAuth | undefined;
  attachments: AttachmentFiles;
  files: ClientFiles;
  earcons: ReturnType<typeof configuredEarcons>;
  settings: ReturnType<typeof configuredLiveSettings>;
}

type SharedParts = {
  base: ApiOptions;
  jobs: AgentJobs;
  mailbox: AgentMailbox;
  artifacts: ClientArtifacts;
};

export function runtimeApi(
  loaded: ReturnType<typeof configuration>,
  ports: VoiceRuntimePorts,
  runtimes: ReturnType<typeof conversationRuntimes<ReturnType<typeof createOwnedRuntime>>>,
  { base, artifacts, ...services }: SharedParts,
  access: BrowserResources,
) {
  const { store, origins } = base;
  const { browserAuth, attachments, files } = access;
  const recordSession = (id: string) => owningSession(store, loaded.cwd, id) ?? runtimes.id();
  const browser = {
    origins,
    store,
    get sessionId() {
      return runtimes.id();
    },
    browserAuth,
    ports,
  };
  return {
    ...base,
    artifacts,
    files,
    setupOnly: false,
    endCall: (owner?: string) => runtimes.current().audio.endByOperator(owner),
    controlCall: (action: import('@ovh/core/contracts').CallControlInput['action']) =>
      runtimes.current().audio.controlCall(action),
    displayedCall: runtimes.displayedCall,
    mcp: (request: Request, identity: RequestIdentity) =>
      runtimes.use(runtimes.id(), (runtime) => handleMcp(runtime.mcp, request, identity)),
    conversations: {
      current: runtimes.id,
      callRunning: () => runtimes.current().audio.callActive,
      select: runtimes.select,
      prepareDelete: runtimes.prepareDelete,
      remove: (id: import('@ovh/core/contracts').SessionId) => {
        runtimes.remove(id);
        attachments.remove(id);
      },
    },
    conversationInputs: conversationInputs(runtimes.load, attachments, digest),
    remoteTasks: {
      end: (
        id: import('@ovh/core/contracts').SessionId,
        call: import('@ovh/core/contracts').CallId,
      ) => runtimes.use(id, (runtime) => runtime.endRemoteTask(call)),
    },
    ...services,
    config: loaded.config,
    publicConfig: () => publicConfig(loaded.config, ports.liveRegistry),
    browserEffectiveConfig: () =>
      browserEffectiveConfig(loaded, ports.liveRegistry, access.settings.earcons.get()),
    sourceSettings: () =>
      announcedSources(runtimes.current(), settingsEvents(store, runtimes.id).announced),
    resolveLive: () => ports.liveRegistry.resolveLive(loaded.config.values.profile).resolved,
    ...auditedSettings(access.settings, loaded.config, store, runtimes.id, {
      selection: liveSelectionChanges(ports.liveRegistry, runtimes.peek, identity, (id) =>
        store.recordEvent(id, 'config.changed', { fields: ['call.reasoning'] }),
      ),
      typedInput: (id) => runtimes.peek(id)?.typedInput(),
      agents: (id) => runtimes.peek(id)?.agentControl.agents.executionChoices(),
      callModels: (id) => runtimes.peek(id)?.callModels(),
    }),
    approvals: approvalSettings(store, loaded, runtimes.id),
    ...browserPages(loaded, ports.secrets, {
      ...browser,
      registry: ports.liveRegistry,
      customAssets: access.earcons.asset,
    }),
    agentEvents: (event: import('@ovh/core/contracts').AgentEvent, sender: string) =>
      runtimes.load(recordSession(event.taskId)).agentControl.event(event, sender),
    requestAnswer: (answer: import('@ovh/core/contracts').RequestAnswer) =>
      runtimes.use(recordSession(answer.requestId), (runtime) =>
        runtime.agentControl.inputs.answer(answer),
      ),
    get messages() {
      return runtimes.current().agentControl.messages;
    },
  };
}

function owningSession(store: Store, folder: string, id: string) {
  const record = store.record(id);
  if (record && store.session(record.sessionId).folder !== folder)
    throw new InputError('Record not found');
  return record?.sessionId;
}
