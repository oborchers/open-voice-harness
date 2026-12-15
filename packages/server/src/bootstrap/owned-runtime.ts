import type { Store } from '@ovh/core';
import type { AttachmentFiles } from '../platform/attachments';
import type { AgentJobs } from '../ingress/mcp-jobs';
import { MessageMcp } from '../ingress/mcp';
import { mcpTransport } from '../platform/mcp-transport';
import { prepareVoice, type VoiceRuntimePorts } from './conversation-runtime';
import type { messageRouting } from './message-routing';
import type { configuration } from './configuration';

export function createOwnedRuntime(
  loaded: ReturnType<typeof configuration>,
  ports: VoiceRuntimePorts,
  store: Store,
  id: import('@ovh/core/contracts').SessionId,
  context: {
    attachments: AttachmentFiles;
    routing: ReturnType<typeof messageRouting>;
    jobs: AgentJobs;
  },
) {
  const { attachments, routing, jobs } = context;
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
      jobs,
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
