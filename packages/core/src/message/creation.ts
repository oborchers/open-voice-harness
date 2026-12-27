import { normalizeTopic, parseId } from '../contracts';
import type {
  AskInput,
  JsonValue,
  MessageData,
  MessageId,
  NotifyInput,
  PendingInput,
  TaskId,
  TranscriptInput,
  VoiceInactiveError,
} from '../contracts';
import type { MessageRuntimePorts } from './ports';
import { messageScope } from './identity';
import { fileAttachments } from './files';

const jsonValue = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value)) as JsonValue;
/** What the sender says the message is about. Never derived or completed here. */
export function subject({ topic, context }: { topic?: string | null; context?: string | null }) {
  return {
    ...(topic && { topic: normalizeTopic(topic) }),
    ...(context && { context: context.trim() }),
  };
}
export class VoiceInactive extends Error {
  constructor() {
    super('No active voice session in the destination conversation');
  }
  result(): VoiceInactiveError {
    return { error: this.message, code: 'voice_inactive' };
  }
}

/** Persist new notices, questions and their linked requests in the existing write order. */
export class MessageCreation {
  constructor(
    private readonly ports: Pick<
      MessageRuntimePorts<never>,
      'store' | 'sessionId' | 'clock' | 'ids' | 'inputs' | 'readVoiceStatus'
    >,
  ) {}
  requireActive(input: NotifyInput | AskInput): void {
    if (input.only_if_active && !this.ports.readVoiceStatus?.(this.ports.sessionId)?.active)
      throw new VoiceInactive();
  }
  ask(input: AskInput, principal: string, taskId?: TaskId, standalone?: true): MessageId {
    // A changed wait duration is a retry of the same question, not a second question.
    const content = { ...input };
    delete content.wait_seconds;
    return this.ports.store.mutate(
      messageScope(this.ports.store.session(this.ports.sessionId).folder, 'ask', principal),
      input.idempotency_key,
      JSON.stringify(content),
      () => {
        this.requireActive(input);
        const requestId = parseId('req', this.ports.ids.next('req'));
        return this.create(
          {
            type: 'ask',
            sender: input.sender,
            principal,
            ...(taskId ? { taskId } : {}),
            ...subject(input),
            priority: 'pause',
            text: input.question,
            idempotency_key: input.idempotency_key,
            options: input.options ?? [],
            createdAt: this.ports.clock.now(),
            requestId,
            ...(standalone ? { standalone } : {}),
            ...(input.only_if_active ? { only_if_active: true } : {}),
            ...(input.expires_in === undefined
              ? {}
              : {
                  expiresAt: new Date(
                    Date.parse(this.ports.clock.now()) + input.expires_in * 1000,
                  ).toISOString(),
                }),
          },
          input,
        );
      },
    );
  }
  create(details: MessageData, ask?: AskInput, transcript?: Partial<TranscriptInput>): MessageId {
    const { store, sessionId } = this.ports;
    const id = parseId('msg', this.ports.ids.next('msg'));
    const { callId, betweenCalls } = store.voice.callState(sessionId);
    const sourceRef = store.modelHistory.sourceReference(sessionId, details.principal);
    store.putRecord({
      id,
      sessionId,
      state: 'queued',
      data: jsonValue({
        ...(callId ? { callId } : {}),
        ...(!details.originId && betweenCalls ? { betweenCalls: true } : {}),
        ...details,
        ...(sourceRef && { sourceRef }),
      }),
    });
    store.transcript(sessionId, {
      role: 'agent',
      origin: 'agent',
      text: details.text,
      hearing: 'uncertain',
      ...(details.requestId ? { requestId: details.requestId } : {}),
      ...(details.taskId ? { taskId: details.taskId } : {}),
      ...subject(details),
      ...transcript,
      ...(details.principal !== 'runtime' && { sender: details.sender }),
      ...(details.files && { attachments: fileAttachments(sessionId, details.files) }),
      messageId: id,
    });
    if (ask && details.requestId) {
      const input: PendingInput = {
        requestId: details.requestId,
        source: details.sender,
        correlationId: ask.idempotency_key,
        kind: 'input',
        question: details.text,
        options: ask.options ?? [],
        details: { messageId: id },
        ...(details.taskId ? { relatedTaskId: details.taskId } : {}),
        ...(details.expiresAt === undefined ? {} : { expiresAt: details.expiresAt }),
      };
      this.ports.inputs.open(input);
    }
    return id;
  }
}
