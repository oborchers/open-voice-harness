import { gptConnectionOptions } from './adapter-settings';
import type {
  GptForkDelegation,
  GptForkWebRtcRequest,
  GptForkWebSocketStart,
} from './generated/provider-contracts';
import type {
  LiveConnect,
  LiveRecording,
  LiveRecordingHistory,
  LiveTransport,
} from '@ovh/core/contracts';
import { gptProviderEvents as events } from './provider-events';
import { gptDelegation, object, text, voiceNote, wireAudio } from './protocol';

export const webRtcClient = {
  data_channel: {
    allowed_client_events: [],
    allowed_server_events: [
      { type: events.inputTranscriptDelta },
      { type: events.outputTranscriptDelta },
    ],
  },
} satisfies NonNullable<NonNullable<GptForkWebRtcRequest['session']>['client']>;

function forkDelegation(input: LiveConnect): GptForkDelegation | undefined {
  const value = gptDelegation(input);
  if (value.type !== 'responses') return;
  const { model, tools, ...settings } = value.responses;
  return {
    type: 'responses',
    ...(value.acknowledgement_delay_ms === undefined
      ? {}
      : { acknowledgement_delay_ms: value.acknowledgement_delay_ms }),
    responses: {
      ...settings,
      ...(model ? { model } : {}),
      tools: tools?.map((tool) => ({ ...tool })) ?? [],
    },
  };
}

function overrides(input: LiveConnect) {
  const delegation = forkDelegation(input);
  return { store: true, ...(delegation ? { delegation } : {}) };
}

export function socketForkStart(input: LiveConnect): GptForkWebSocketStart {
  const { audioFormat } = gptConnectionOptions(input.options);
  return {
    type: events.startSession,
    session: {
      ...overrides(input),
      ...(audioFormat ? { audio: { format: wireAudio[audioFormat] } } : {}),
    },
  };
}

export function mediaForkConfig(input: LiveConnect): NonNullable<GptForkWebRtcRequest['session']> {
  return { ...overrides(input), client: webRtcClient };
}

export function forkUrl(endpoint: string, id: string): string {
  return `${endpoint}/${encodeURIComponent(id)}/fork`;
}

export function recordingConfiguration(transport: LiveTransport, input: LiveConnect) {
  const { delegation = 'responses', provider: options } = gptConnectionOptions(input.options);
  const inherited = {
    model: input.model,
    voice: input.voice,
    delegation,
    safety: options?.safety_identifier,
    ...(input.model === 'gpt-live-1.2'
      ? { speechEagerness: gptConnectionOptions(input.options).speechEagerness }
      : {}),
    delay: delegation === 'responses' ? undefined : options?.acknowledgement_delay_ms,
    // A fork keeps the instructions of its recording, so one without this note cannot continue.
    note: delegation === 'responses' ? voiceNote : undefined,
    ...recordingMedia(transport, input),
  };
  const responses = { ...options?.responses };
  delete responses.hostedTools;
  const overrides =
    delegation === 'responses'
      ? [
          ...optionPaths(responses),
          ...(options?.acknowledgement_delay_ms === undefined ? [] : ['acknowledgement_delay_ms']),
        ]
      : [];
  return { inherited, overrides };
}

function recordingMedia(transport: LiveTransport, input: LiveConnect) {
  if (transport !== 'webrtc') return {};
  const { idle } = input;
  const { wakeThreshold } = gptConnectionOptions(input.options);
  return {
    wake: wakeThreshold,
    standby: (idle?.policy ?? 'active') === 'active' ? undefined : (idle?.standbyAfterSeconds ?? 5),
  };
}

function optionPaths(options: object, prefix = ''): string[] {
  return Object.entries(options).flatMap(([key, value]) => {
    const path = prefix + key;
    return key === 'reasoning' || key === 'text'
      ? [path, ...optionPaths(object(value), path + '.')]
      : [path];
  });
}

/** Finalization belongs to the provider connection, even after its relay is removed. */
export class GptRecording {
  private id: string | undefined;
  private storing = false;
  constructor(
    readonly port: LiveRecording,
    public contextTokens: number,
  ) {}

  started(
    session: Record<string, unknown>,
    forked: boolean,
    admitted?: LiveRecordingHistory,
  ): void {
    const id = text(session['id']);
    if (!id || this.id) return;
    this.id = id;
    this.storing = session['store'] !== false;
    if (this.storing) this.port.started(id, forked, admitted);
    else this.port.unavailable?.();
  }

  event(event: Record<string, unknown>): void {
    if (event['type'] !== events.sessionClosed || !this.id) return;
    const session = object(event['session']);
    this.finish(session['id'] === this.id && session['store'] !== false);
  }

  receive(data: string): void {
    try {
      this.event(object(JSON.parse(data)));
    } catch {
      // Invalid events cannot confirm finalization.
    }
  }

  finish(confirmed = false): void {
    if (!this.id) return;
    this.id = undefined;
    if (this.storing) this.port.finished(confirmed, this.contextTokens);
  }
}
