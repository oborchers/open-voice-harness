import type { Store } from '@ovh/core';
import { AttachmentFiles } from '../../platform/attachments';
import { MessageMcp } from '../../ingress/mcp';
import { canvasDesk } from '../../ingress/canvas-api';
import { mcpTransport } from '../../platform/mcp-transport';
import { scheduler } from '../../platform/provider';
import { decisionDesk } from '../../ingress/decision-api';
import { noteRejection } from '../../ingress/rejections';
import type { AgentJobs } from '../../ingress/mcp-jobs';
import type { AgentMailbox } from '../../ingress/mailbox-api';
import type { configuration } from '../configuration';
import { prepareVoice, type VoiceRuntimePorts } from '../conversation-runtime';
import type { messageRouting } from '../message-routing';
import type { ClientArtifacts } from '../../ingress/artifact-client';
import type { ClientFiles } from '../../ingress/file-client';

export function createOwnedRuntime(
  loaded: ReturnType<typeof configuration>,
  ports: VoiceRuntimePorts,
  store: Store,
  id: import('@ovh/core/contracts').SessionId,
  context: {
    attachments: AttachmentFiles;
    routing: ReturnType<typeof messageRouting>;
    jobs: AgentJobs;
    mailbox?: AgentMailbox;
    artifacts: ClientArtifacts;
    files: ClientFiles;
  },
) {
  const { attachments, routing, jobs, mailbox, artifacts, files } = context;
  const voice = prepareVoice(loaded, ports, store, id, {
    files: attachments,
    messageRouting: routing,
  });
  try {
    const mcp = new MessageMcp(
      voice.agentControl.messages,
      mcpTransport,
      routing.status,
      voice.services.httpBridge(voice.gate),
      {
        jobs,
        mailbox,
        artifacts,
        files,
        canvas: ports.canvas,
        canvasDesk: canvasDesk(store, loaded.cwd),
        decisions: decisionDesk(store, loaded.cwd, ports.liveScheduler ?? scheduler),
        documents: { documents: store.workspace.documents, folder: loaded.cwd },
        controlCall: (action) => voice.audio.controlCall(action),
        rejected: (tool, error) => noteRejection(store, id, { tool }, error),
      },
    );
    return {
      ...voice,
      get audio() {
        return voice.audio;
      },
      mcp,
      close(deleted = false) {
        mcp.close();
        voice.close(deleted);
      },
    };
  } catch (error) {
    voice.close();
    throw error;
  }
}

export function attachmentFiles(loaded: ReturnType<typeof configuration>) {
  return new AttachmentFiles(
    `${loaded.home}/state/attachments`,
    loaded.config.values.profile.attachments!,
  );
}
