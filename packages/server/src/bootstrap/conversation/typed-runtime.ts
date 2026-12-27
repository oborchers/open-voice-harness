import { runToolBatch } from '@ovh/agents';
import type { Store } from '@ovh/core';
import type { SessionId } from '@ovh/core/contracts';
import type { configuration } from '../configuration';
import type { VoiceRuntimePorts } from '../runtime-ports';
import type { ownedVoice } from '../call/owned-voice';
import type { AttachmentFiles } from '../../platform/attachments';
import { TypedConversation } from '../../ingress/typed-conversation';
import { conversationTextChoice } from '../conversation-text-choice';
import { noTextModel, requireTextModel } from '../typed-model';
import { workspaceSecrets } from '../secrets';
import { toolInputs } from '../artifact-tool-input';
import { instructionReader } from '../instruction-reader';
import { persona, textRules } from '../conversation-rules';
import { typedActions } from './typed-actions';
import { conversationTextRoute } from '../conversation-text-route';
import { clock, identity } from '../../platform/runtime';

type TypedRuntimeOptions = {
  loaded: ReturnType<typeof configuration>;
  ports: VoiceRuntimePorts;
  store: Store;
  sessionId: SessionId;
  files: AttachmentFiles;
};

export function attachTyped(owned: ReturnType<typeof ownedVoice>, options: TypedRuntimeOptions) {
  const { loaded, ports, store, sessionId, files } = options;
  const { services, gate, live, agentControl } = owned;
  const route = conversationTextRoute({
    profile: () => loaded.config.values.profile,
    callProfile: owned.callProfile,
    callActive: () => owned.audio.callActive,
    store,
    session: sessionId,
    registry: ports.liveRegistry,
    secrets: workspaceSecrets(loaded, ports.secrets),
    http: ports.textModelHttp,
  });
  const override = ports.textModel;
  const { profile } = loaded.config.values;
  const actions = typedActions();
  const typed = new TypedConversation({
    store,
    session: sessionId,
    files,
    next: () => identity.next('txt'),
    now: () => clock.now(),
    model: (id) => override ?? requireTextModel(route(id)),
    tools: () =>
      actions.offer(
        services.tools.modelDefinitions().filter(({ name }) => name !== instructionReader),
      ),
    runToolBatch,
    policy: () => actions.allows,
    resolveToolInput: toolInputs(store, sessionId, services.mcp, () =>
      agentControl.agents.preferredAgent(),
    ),
    captureContext: services.ruleState.captureContext,
    instructions: () =>
      [persona(profile).text, services.ruleState.prompt(), ...textRules(profile.strings)].join(
        '\n',
      ),
    gate,
    live,
    liveReply: () => owned.callProfile().strings['typed_live_reply'] ?? '',
    audio: () => owned.audio,
    spokenReply: () => owned.callProfile().strings['typed_reply_spoken'] ?? '',
  });
  return {
    ...owned,
    get audio() {
      return owned.audio;
    },
    typed,
    textChoice: conversationTextChoice(store, sessionId, route, !!override),
    typedInput: (): NonNullable<import('@ovh/core/contracts').LiveSettings['typedInput']> => {
      const direct = typed.supportsLiveText();
      const selected = route(undefined, null, null);
      if (override) return { direct };
      return selected
        ? {
            direct,
            model: selected.model,
            // The lists in settings belong to the selected provider, not to this route.
            ...(selected.selectable && !route.switched() ? { selectable: true } : {}),
          }
        : { direct, problem: noTextModel };
    },
    close(deleted = false) {
      typed.close();
      owned.close(deleted);
    },
  };
}
