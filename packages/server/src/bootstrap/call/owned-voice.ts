import type { EffectGate } from '@ovh/core';
import type { LiveAdapter, RuntimeConfig, JsonValue } from '@ovh/core/contracts';
import type { toolServices } from '../tools';
import type { agentRuntime } from '../agents';
import type { ToolDispatcher } from '../tool-dispatcher';
import type { voiceRelay } from '../voice';

export function ownedVoice(
  resources: {
    live: LiveAdapter;
    services: ReturnType<typeof toolServices>;
    tools: ReturnType<ReturnType<typeof toolServices>['bind']>;
    agentControl: ReturnType<typeof agentRuntime>;
    dispatcher: ToolDispatcher;
    gate: EffectGate;
    callProfile(this: void): RuntimeConfig['profile'];
    callToolPolicy(this: void): (name: string, input?: JsonValue) => boolean;
  },
  makeAudio: () => ReturnType<typeof voiceRelay>,
  provider: { refresh(): void; changed(): boolean },
) {
  let audio = makeAudio();
  return {
    ...resources,
    ruleFiles: resources.services.ruleState.files,
    skillSettings: resources.services.ruleState.skillSettings,
    instructions: (reload: boolean) =>
      resources.services.ruleState.settings(audio.callActive, reload),
    get audio() {
      return audio;
    },
    prepareCall() {
      if (provider.changed() && !audio.callActive) this.activate();
    },
    activate() {
      audio.close();
      provider.refresh();
      audio = makeAudio();
    },
    close(deleted = false) {
      audio.close();
      resources.dispatcher.close();
      resources.live.close();
      resources.agentControl.close(deleted);
      resources.tools.close();
    },
  };
}
