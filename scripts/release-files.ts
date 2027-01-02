/**
 * The files that a recorded live result depends on, written out per provider and per flow. Nothing
 * here is derived from imports. `tests/unit/release-checksum.test.ts` follows the imports and fails
 * for a file that a flow runs and that is neither listed nor left out with a reason.
 */
import type { ProviderId } from '../tests/live/tool-choice/providers';

/** What every result depends on. */
export const commonFiles = {
  tools: [
    'packages/tools/src/**/*.ts',
    'packages/server/src/bootstrap/*tool*.ts',
    'packages/server/src/bootstrap/instruction-reader.ts',
  ],
  instructions: [
    'packages/core/src/envelope.ts',
    'packages/core/src/settings/config.ts',
    'packages/server/src/bootstrap/conversation-rules.ts',
    'packages/server/src/bootstrap/live-instructions.ts',
    'packages/server/src/bootstrap/voice.ts',
  ],
  /** What passes speech, typed text and results between a call and the model. */
  call: [
    'packages/server/src/bootstrap/call/*.ts',
    'packages/server/src/bootstrap/conversation-runtime.ts',
    'packages/server/src/bootstrap/replaceable-live.ts',
    'packages/server/src/ingress/attention-playback.ts',
    'packages/server/src/ingress/audio.ts',
    'packages/server/src/ingress/awaited-work.ts',
    'packages/server/src/ingress/call/*.ts',
    'packages/server/src/ingress/hang-up.ts',
    'packages/server/src/ingress/local-time.ts',
    'packages/server/src/ingress/relay-output.ts',
    'packages/server/src/ingress/rtc-relay.ts',
    'packages/server/src/ingress/summary-context.ts',
    'packages/server/src/ingress/typed-*.ts',
    'packages/server/src/ingress/unheard-answer.ts',
    'packages/server/src/ingress/voice-*.ts',
  ],
};

/**
 * How the page and the server set up, play and recover the media connection. Only the flows with
 * `connection` depend on it.
 */
export const connectionFiles = [
  'apps/web/platform/rtc*.ts',
  'apps/web/platform/device*.ts',
  'apps/web/platform/network.ts',
  'apps/web/platform/audio-output.ts',
  'apps/web/platform/voice-*.ts',
  'apps/web/platform/call.ts',
  'apps/web/platform/call-keys.ts',
  'apps/web/platform/call-resume.ts',
  'apps/web/platform/microphone-memory.ts',
  'apps/web/platform/start-selection.ts',
  'apps/web/platform/microphones.ts',
  'apps/web/platform/audio-recovery.ts',
  'apps/web/platform/ducking-devices.ts',
  // The call waits for the ready sound, and the worklet and the detector load from these paths.
  'apps/web/platform/assets.ts',
  'apps/web/platform/audio-clock.ts',
  'apps/web/platform/earcons.ts',
  // Voice detection and the microphone's way to it, which gate the microphone and the output.
  'apps/web/platform/model.ts',
  'apps/web/worklet.ts',
  'apps/web/audio/*.ts',
  'apps/web/client/*.ts',
  'packages/server/src/ingress/audio-channel.ts',
  'packages/server/src/ingress/away-deadline.ts',
  'packages/server/src/ingress/call-guard.ts',
  'packages/server/src/ingress/lease.ts',
  'packages/server/src/ingress/provider-recovery.ts',
];

const live = (...names: string[]) => names.map((name) => `packages/live/src/${name}.ts`);
const contracts = (...names: string[]) =>
  names.map((name) => `packages/core/src/contracts/${name}.ts`);

/** Code of the adapters that both providers run, with its runtime helpers from the contracts. */
const bothAdapters = [
  ...live(
    'adapter-settings',
    'append-tokens',
    'audio-offer',
    'default-voices',
    'gemini-tools',
    'instruction-budget',
    'openai-strict',
    'protocol',
    'provider-diagnostic',
    'provider-events',
    'responses-selection',
  ),
  'packages/live/src/generated/provider-*.{ts,js}',
  ...contracts('input-error', 'live-adapter'),
  'packages/server/src/platform/provider.ts',
];

/**
 * The live adapter code of each provider. Model lists, setup texts and the registry are left out:
 * what they give a call counts as a value, see `setupDefaults`.
 */
export const adapterFiles: Record<ProviderId, string[]> = {
  'gpt-live': [
    ...bothAdapters,
    ...live(
      'gpt-accounting',
      'gpt-capabilities',
      'gpt-context',
      'gpt-delegation-update',
      'gpt-event-observation',
      'gpt-events',
      'gpt-injection',
      'gpt-input',
      'gpt-live',
      'gpt-recording',
      'gpt-tool-update',
      'gpt-transport',
      'gpt-usage',
      'gpt-webrtc-provider',
      'responses',
      'webrtc',
      'webrtc-session',
    ),
    ...contracts('retry'),
  ],
  'gemini-live': [
    ...bothAdapters,
    ...live(
      'gemini-capabilities',
      'gemini-context',
      'gemini-events',
      'gemini-link',
      'gemini-live',
      'gemini-output',
      'gemini-setup',
      'gemini-usage',
      'gemini-voices',
      'gemini-webrtc-provider',
      'languages',
    ),
  ],
};

const probe = (...names: string[]) => names.map((name) => `tests/live/tool-choice/${name}.ts`);

/**
 * These start every flow and so import every flow. They count for each flow without their imports.
 */
export const controlFiles = ['tests/live/tool-choice-probe.ts', ...probe('release', 'suite')];

/** The probe code that every flow runs. */
const everyFlow = [
  ...controlFiles,
  ...probe(
    'capture',
    'cases',
    'catalog',
    'client',
    'clock',
    'decide-cases',
    'flows',
    'mcp-server',
    'new-setup',
    'providers',
    'session',
    'skills',
    'speech',
    'turn',
  ),
  'tests/fixtures/mcp-tasks.json',
  'tests/live/browser-voice.ts',
  'tests/live/pcm-wave.ts',
  'tests/live/transport.ts',
];
const scored = [...everyFlow, ...probe('decide', 'evaluate', 'past', 'run')];
/** Heard and judged by sound. */
const disturbed = [
  ...everyFlow,
  ...probe('disturbed', 'disturbed-judge', 'first-answer', 'months', 'transcribe'),
];

/** The probe code of each probed core flow. */
export const flowFiles: Record<string, string[]> = {
  session: scored,
  own: scored,
  catalog: scored,
  none: scored,
  offer: [...everyFlow, ...probe('evaluate', 'offer')],
  interrupt: disturbed,
  reconnect: disturbed,
  'first-answer': [...everyFlow, ...probe('first-answer', 'transcribe')],
};
