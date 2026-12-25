import type { LiveEvent, LiveSocket, VoiceUsageObserver } from '@ovh/core/contracts';
import { accountLateVoice } from './gpt-accounting';
import type { GptRecording } from './gpt-recording';
import type { GptInjectionReceipts } from './gpt-injection';
import { ownCommandId, startupInstructionEvent } from './gpt-injection';
import type { ClientDispatcher } from './client-dispatcher';
import type { Responses } from './responses';
import {
  errorTarget,
  providerDiagnostic,
  streamsClosed,
  type ProviderDiagnostic,
} from './provider-diagnostic';
import { gptAppendAcknowledgments, gptProviderEvents } from './provider-events';
import { observeGptEvent, transcriptEvents } from './gpt-event-observation';
import { gptFinalUsage, gptUsage, withGptPriceVersion } from './gpt-usage';
import { gptTranscript, number, object, text } from './protocol';

interface GptEventPort {
  generation(): number;
  active(): boolean;
  ready(): boolean;
  forked(): boolean;
  forkContextId(): string | undefined;
  model(): string | undefined;
  contextLimit(): number | undefined;
  recording(): GptRecording | undefined;
  client(): ClientDispatcher | undefined;
  responses(): Responses | undefined;
  socket(): LiveSocket | undefined;
  receipts(): GptInjectionReceipts;
  observeDelegation(event: Record<string, unknown>): void;
  lateVoiceUsage(): VoiceUsageObserver | undefined;
  updates(): { event(type: string, event: Record<string, unknown>): boolean }[];
  emit(event: LiveEvent): void;
  error(code: string, diagnostic?: ProviderDiagnostic): void;
  ended(reason: string): void;
  started(event: Record<string, unknown>): void;
  ack(id: string, offset?: number): void;
  setContextUsed(tokens: number): void;
  observeSpeech(): void;
}

/** Dispatch provider events in wire order against the current connection state. */
export class GptEvents {
  constructor(private readonly port: GptEventPort) {}
  receive(data: string): void {
    try {
      this.event(object(JSON.parse(data)));
    } catch {
      this.port.error('invalid_provider_event');
    }
  }
  private event(event: { [key: string]: unknown }): void {
    const type = text(event['type']);
    this.port.observeDelegation(event);
    if (type === gptProviderEvents.sessionClosed) {
      this.port.recording()?.event(event);
      if (this.port.active() && this.port.forked()) {
        this.port.error('provider_closed');
        return;
      }
      this.closedEvent(event);
      return;
    }
    if (!this.port.active())
      return accountLateVoice(event, this.port.generation(), this.port.lateVoiceUsage());
    observeGptEvent(event, this.port.generation(), (event) => this.port.emit(event));
    if (type === gptProviderEvents.sessionStarted) {
      this.port.started(event);
      return;
    }
    if (this.port.updates().some((update) => update.event(type, event))) return;
    this.port.client()?.event(event);
    if (type === gptProviderEvents.usageUpdated) this.usage(event);
    else if (this.powerEvent(type)) return;
    else if (type === gptProviderEvents.outputAudioDelta) this.outputActivity(event);
    else if (transcriptEvents.includes(type)) this.transcript(type, event);
    else if (gptAppendAcknowledgments.includes(type))
      this.port.ack(text(event['client_event_id']), number(event['end_ms']));
    else this.delegationEvent(type, event);
  }
  private delegationEvent(type: string, event: Record<string, unknown>): void {
    if (type === gptProviderEvents.responseEvent)
      this.port.responses()?.event(event['event'], text(event['delegation_id']));
    else if (type === 'error') this.providerError(event);
  }
  private providerError(event: { [key: string]: unknown }): void {
    const error = object(event['error']);
    const clientId = text(error['client_event_id']) || text(event['client_event_id']);
    if (clientId.startsWith(startupInstructionEvent)) {
      this.port.error('provider_rejected', providerDiagnostic(error));
      return;
    }
    const append = this.port.receipts().get(clientId);
    if (this.port.forkContextId() !== undefined && append?.id === this.port.forkContextId()) {
      this.port.error('fork_start_failed', providerDiagnostic(error));
      return;
    }
    const requestRejected = [
      'invalid_request_error',
      'authentication_error',
      'permission_error',
    ].includes(text(error['type']));
    const diagnostic = { ...providerDiagnostic(error), ...errorTarget(event) };
    if (!ownCommandId(clientId)) this.failResponses(diagnostic);
    if (this.port.forked() || (!this.port.ready() && requestRejected))
      this.port.error('provider_rejected', diagnostic);
    else if (requestRejected || append?.typed) this.commandRejected(diagnostic, clientId);
    else this.port.error('provider_error', diagnostic);
  }
  /** A failed response gets a bare error and no final event, whatever the reason. */
  private failResponses(diagnostic: ProviderDiagnostic): void {
    const responses = this.port.responses();
    if (streamsClosed(diagnostic)) responses?.disconnected();
    else responses?.failed(diagnostic.responseId, diagnostic.delegationId);
  }
  commandRejected(diagnostic: ProviderDiagnostic, clientId: string): void {
    const append = this.port.receipts().get(clientId);
    if (append?.typed) this.port.receipts().forget(append);
    this.port.emit({
      type: 'error',
      providerGen: this.port.generation(),
      code: 'provider_command_rejected',
      message: append?.typed ? 'Provider rejected typed input' : 'Provider command rejected',
      ...(append?.typed ? { injectionId: append.id } : {}),
      ...diagnostic,
    });
  }
  /** The sideband reflects the output audio. Only the fact that there is output counts. */
  private outputActivity(event: Record<string, unknown>): void {
    if (!text(event['delta'])) return;
    this.port.observeSpeech();
    this.port.emit({
      type: 'outputActivity',
      providerGen: this.port.generation(),
      observation: 'observed',
    });
  }
  private transcript(type: string, event: Record<string, unknown>): void {
    if (type === gptProviderEvents.outputTranscriptDelta) this.port.observeSpeech();
    this.port.emit(gptTranscript(type, event, this.port.generation()));
  }
  private powerEvent(type: string): boolean {
    if (type !== gptProviderEvents.sessionPaused && type !== gptProviderEvents.sessionResumed)
      return false;
    this.port.emit({
      type: type === gptProviderEvents.sessionPaused ? 'paused' : 'resumed',
      providerGen: this.port.generation(),
      observation: 'observed',
    });
    return true;
  }
  private usage(event: Record<string, unknown>): void {
    const { used, usage } = gptUsage(event, this.port.generation(), this.port.contextLimit());
    const ratio = usage.contextUsageRatio;
    if (used !== undefined) this.port.setContextUsed(Math.ceil(used));
    else if (ratio !== undefined && ratio <= 1)
      this.port.setContextUsed(Math.ceil(ratio * this.port.contextLimit()!));
    this.port.emit(withGptPriceVersion(usage, this.port.model()));
  }
  private closedEvent(event: { [key: string]: unknown }): void {
    accountLateVoice(event, this.port.generation(), this.port.lateVoiceUsage());
    const usage = gptFinalUsage(event, this.port.generation());
    if (usage) this.port.emit(withGptPriceVersion(usage, this.port.model()));
    this.port.ended(text(event['reason']) || 'provider_closed');
    this.port.socket()?.close();
  }
}
