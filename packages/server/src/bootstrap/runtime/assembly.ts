import { ToolCalls } from '@ovh/core';
import type { AgentSubmission } from '@ovh/core/contracts';
import type { ApiOptions } from '../../ingress/api';
import type { RuntimePorts } from '../conversation-runtime';
import { bindVoicePorts } from '../conversation-runtime';
import type { configuration } from '../configuration';
import type { liveRegistry } from '../live-registry';
import type { runtimeState } from './state';
import { runtimeApi, type BrowserResources } from './runtime-api';
import { prepareConfiguration } from '../prepare-configuration';
import { agentAdmission } from '../agent-admission';
import { conversationRuntimes } from '../conversation-runtimes';
import { messageRouting } from '../message-routing';
import { agentJobs } from '../agent-jobs';
import { agentMailbox } from '../agent-mailbox';
import { assertMailboxKept } from '../mailbox-guard';
import { clientArtifacts } from '../client-artifacts';
import { configuredTitles } from '../title-model';
import { createOwnedRuntime } from './owned-runtime';
import { fileServices } from './file-services';

/** Validates a configuration now and builds its runtime when called. */
export function activation(parts: {
  loaded: ReturnType<typeof configuration>;
  ports: RuntimePorts;
  voicePorts: RuntimePorts;
  state: ReturnType<typeof runtimeState>;
  base: () => ApiOptions;
  registry: ReturnType<typeof liveRegistry>;
  browserAuth: BrowserResources['browserAuth'];
}) {
  const { loaded, registry, state, voicePorts, browserAuth } = parts;
  return (target: ReturnType<typeof configuration>) => {
    if (target !== loaded) assertMailboxKept(state.store, target.cwd, target.config.values.profile);
    const { earcons, settings, configured } = prepareConfiguration(
      target,
      target === loaded ? undefined : loaded,
      registry,
      parts.ports,
    );
    if (!configured) return;
    return (selected: import('@ovh/core/contracts').SessionId | undefined) =>
      activateRuntime(
        target,
        voicePorts,
        // A reload keeps the conversation the user has selected.
        selected ? { ...state, session: state.store.session(selected) } : state,
        // The startup conversation may be deleted by the time of a reload.
        { ...parts.base(), ...(selected ? { sessionId: selected } : {}) },
        { registry, earcons, settings, browserAuth },
      );
  };
}

export function activateRuntime(
  loaded: ReturnType<typeof configuration>,
  ports: RuntimePorts,
  state: ReturnType<typeof runtimeState>,
  base: ApiOptions,
  context: Omit<BrowserResources, 'attachments' | 'files'> & {
    registry: ReturnType<typeof liveRegistry>;
  },
) {
  const admission = agentAdmission(state.store, loaded.config.values.profile);
  const cleanup: Array<() => void> = [() => admission.close()];
  try {
    return assembleRuntime(loaded, ports, state, base, { ...context, admission, cleanup });
  } catch (error) {
    for (const close of cleanup) close();
    throw error;
  }
}

function assembleRuntime(
  loaded: ReturnType<typeof configuration>,
  ports: RuntimePorts,
  state: ReturnType<typeof runtimeState>,
  base: ApiOptions,
  context: Omit<BrowserResources, 'attachments' | 'files'> & {
    registry: ReturnType<typeof liveRegistry>;
    admission: ReturnType<typeof agentAdmission>;
    cleanup: Array<() => void>;
  },
) {
  const { store, session } = state;
  const { browserAuth, earcons, settings, registry, admission, cleanup } = context;
  const voicePorts = bindVoicePorts(ports, registry, admission, loaded);
  const { attachments, files } = fileServices(loaded, store, cleanup);
  const artifacts: ReturnType<typeof clientArtifacts> = clientArtifacts({
    store,
    files: attachments,
    folder: loaded.cwd,
    current: () => runtimes.id(),
    use: (id, operation) => runtimes.use(id, operation),
  });
  const runtimes = conversationRuntimes({
    store,
    folder: loaded.cwd,
    initial: session.id,
    create: (id) =>
      createOwnedRuntime(loaded, { ...voicePorts, ...settings.earcons.callPorts }, store, id, {
        attachments,
        routing: {
          voiceTarget: (...args) => routing.voiceTarget(...args),
          readVoiceStatus: (id) => routing.readVoiceStatus(id),
          owner: (ownerId) => routing.owner(ownerId),
          route: (...args) => routing.route(...args),
          status: (taskId, principal) => routing.status(taskId, principal),
        },
        artifacts,
        files,
        mailbox: {
          agentFor: (sender) => mailbox.agentFor(sender),
          take: (...args) => mailbox.take(...args),
          report: (...args) => mailbox.report(...args),
        },
        jobs: {
          external: (taskId) => jobs.external(taskId),
          submit: (...args) => jobs.submit(...args),
          read: (...args) => jobs.read(...args),
          snapshot: (...args) => jobs.snapshot(...args),
          cancel: (...args) => jobs.cancel(...args),
        },
      }),
  });
  cleanup.unshift(() => runtimes.close());
  const routing: ReturnType<typeof messageRouting> = messageRouting({
    store,
    folder: loaded.cwd,
    current: runtimes.id,
    load: runtimes.load,
    readVoiceStatus: (id) => runtimes.peek(id)?.audio.voiceStatus,
    use: runtimes.use,
  });
  const jobs = agentJobs({
    store,
    folder: loaded.cwd,
    profile: loaded.config.values.profile,
    current: runtimes.id,
    use: runtimes.use,
  });
  const mailbox = agentMailbox({
    store,
    folder: loaded.cwd,
    profile: loaded.config.values.profile,
    use: runtimes.use,
    ready: (taskId) => admission.ready({ taskId } as AgentSubmission),
  });
  const owners = store.remoteMcp.owners(loaded.cwd);
  ToolCalls.interruptOrphans(store, loaded.cwd, [session.id, ...owners]);
  // Waiting tasks keep their deadline, and tasks taken before the restart become unknown.
  const held = store.mailbox.open(loaded.cwd).map((task) => task.sessionId);
  for (const id of new Set([...owners, ...held])) runtimes.load(id);
  const access = { browserAuth, attachments, files, earcons, settings };
  const stopTitles = configuredTitles(loaded, ports, store);
  cleanup.unshift(stopTitles);
  const apiOptions = runtimeApi(
    loaded,
    voicePorts,
    runtimes,
    { base, jobs, mailbox, artifacts },
    access,
  );
  return {
    apiOptions,
    runtimes,
    close() {
      for (const close of cleanup) close();
    },
  };
}
