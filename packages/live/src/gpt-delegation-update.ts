import type {
  LiveConnect,
  LiveDelegationSelection,
  LiveSelectionStatus,
  Scheduler,
} from '@ovh/core/contracts';
import { gptConnectionOptions } from './adapter-settings';
import type { GptResponsesOptions, GptSessionUpdate } from './generated/provider-contracts';
import { object, text } from './protocol';
import { gptProviderEvents } from './provider-events';
import { responsesModel } from './responses-models';
import { responsesSelection } from './responses-selection';

type Status = LiveSelectionStatus['status'];
type Report = (result: LiveSelectionStatus) => void;

interface Change {
  selection: LiveDelegationSelection;
  id: string;
  status: Status;
  report: Report;
  resolve: (status: Status) => void;
  cancelTimeout?: () => void;
}

interface Attempt {
  change: Change;
  previous: LiveDelegationSelection;
  acknowledged: boolean;
}

export class GptDelegationUpdate {
  private confirmed: LiveDelegationSelection | undefined;
  private backendRejected = false;
  private desired: Change | undefined;
  private summary: NonNullable<GptResponsesOptions['reasoning']>['summary'];
  private sentEffort = false;
  private readonly attempts = new Map<string, Attempt>();

  constructor(
    private readonly send: (event: GptSessionUpdate) => boolean,
    private readonly scheduler?: Scheduler,
  ) {}

  model(): string | null | undefined {
    return this.backendRejected ? null : this.confirmed?.model;
  }

  connect(input: LiveConnect): LiveConnect {
    const options = gptConnectionOptions(input.options);
    const base = responsesSelection(options);
    if (!base) {
      this.reset();
      return input;
    }
    const confirmed = this.desired ? (this.confirmed ?? base) : base;
    this.confirmed = confirmed;
    this.backendRejected = false;
    this.summary = options.provider?.responses?.reasoning?.summary;
    this.sentEffort = Boolean(confirmed.reasoningEffort);
    this.attempts.clear();
    return {
      ...input,
      options: {
        ...input.options,
        backendModel: confirmed.model,
        backendEffort: confirmed.reasoningEffort ?? 'provider-default',
      },
    };
  }

  update(selection: LiveDelegationSelection, id: string, report: Report): Promise<Status> {
    if (!this.confirmed) {
      report({ ...selection, changeId: id, status: 'next-call' });
      return Promise.resolve('next-call');
    }
    const previous = this.desired;
    if (previous?.status === 'pending') this.finish(previous, 'pending');
    return new Promise((resolve) => {
      const change: Change = { selection, id, status: 'pending', report, resolve };
      this.desired = change;
      report({ ...selection, changeId: id, status: 'pending' });
      this.flush();
      if (change.status !== 'pending') return;
      if (this.scheduler)
        change.cancelTimeout = this.scheduler.after(3000, () => this.finish(change, 'pending'));
      else this.finish(change, 'pending');
    });
  }

  ready(): void {
    // Keep an unacknowledged change open and send it on the now-ready control channel.
    this.flush();
  }

  private flush(): void {
    const change = this.desired;
    if (change?.status !== 'pending' || !this.confirmed) return;
    const { model, reasoningEffort } = change.selection;
    const effort = reasoningEffort ?? responsesModel(model)?.default;
    if (!effort && this.sentEffort) {
      this.finish(change, 'next-call');
      return;
    }
    const eventId = `delegation_update_${change.id}`;
    const previous = this.attempts.get(eventId)?.previous ?? this.confirmed;
    const attempt = { change, previous, acknowledged: false };
    this.attempts.set(eventId, attempt);
    if (this.send(this.payload(eventId, model, effort))) {
      this.sentEffort ||= Boolean(effort);
    } else {
      this.attempts.delete(eventId);
    }
  }

  private payload(
    eventId: string,
    model: string,
    effort: LiveDelegationSelection['reasoningEffort'],
  ): GptSessionUpdate {
    const reasoning = {
      ...(this.summary ? { summary: this.summary } : {}),
      ...(effort ? { effort } : {}),
    };
    return {
      type: gptProviderEvents.updateSession,
      event_id: eventId,
      session: {
        delegation: {
          type: 'responses',
          responses: { model, ...(effort || this.summary ? { reasoning } : {}) },
        },
      },
    };
  }

  event(type: string, event: Record<string, unknown>): boolean {
    if (type !== gptProviderEvents.sessionUpdated && type !== 'error') return false;
    const error = object(event['error']);
    const id = text((type === 'error' ? error : event)['client_event_id']);
    if (!id.startsWith('delegation_update_')) return false;
    const attempt = this.attempts.get(id);
    if (!attempt) return true;
    if (type === gptProviderEvents.sessionUpdated) {
      this.confirm(id, attempt);
    } else {
      this.reject(id, attempt, error);
    }
    return true;
  }

  closed(reason: string): void {
    if (
      !['replacing', 'renewal', 'error', 'idle_policy', 'client_away', 'client_replaced'].includes(
        reason,
      )
    )
      this.reset();
  }

  reset(): void {
    if (this.desired?.status === 'pending') this.finish(this.desired, 'next-call');
    this.confirmed = this.desired = undefined;
    this.backendRejected = false;
    this.sentEffort = false;
    this.attempts.clear();
  }

  private confirm(eventId: string, { change, acknowledged }: Attempt): void {
    if (acknowledged) return;
    // Acknowledgments reflect commands in transport order. Drop superseded attempts
    // once the provider acknowledges the newer command.
    for (const [id, attempt] of this.attempts) {
      if (id === eventId) {
        attempt.previous = this.confirmed ?? attempt.previous;
        attempt.acknowledged = true;
        break;
      }
      this.attempts.delete(id);
    }
    this.confirmed = change.selection;
    this.backendRejected = false;
    this.finish(change, 'applied');
  }

  private reject(
    eventId: string,
    { change, previous, acknowledged }: Attempt,
    error: Record<string, unknown>,
  ) {
    if (acknowledged) this.confirmed = previous;
    this.attempts.delete(eventId);
    const message = text(error['message']) || text(error['code']);
    this.backendRejected ||= error['code'] === 'responses_validation_failed';
    const previousModel = this.backendRejected ? undefined : this.confirmed?.model;
    this.finish(change, 'rejected', {
      ...(message ? { message } : {}),
      ...(previousModel ? { previousModel } : {}),
    });
  }

  private finish(change: Change, status: Status, detail: Partial<LiveSelectionStatus> = {}) {
    change.cancelTimeout?.();
    delete change.cancelTimeout;
    change.status = status;
    change.report({ ...change.selection, changeId: change.id, status, ...detail });
    change.resolve(status);
  }
}
