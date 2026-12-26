import type { LiveConnect, LiveTool, LiveToolUpdate, Scheduler } from '@ovh/core/contracts';
import type { GptSessionUpdate } from './generated/provider-contracts';
import { gptDelegation, object, text } from './protocol';
import { gptProviderEvents } from './provider-events';

const prefix = 'tool_catalog_';

/** An update writes through the existing control channel and has no model turn. */
export class GptToolUpdate {
  private sequence = 0;
  /** The refusal of each update of this connection, which can arrive after a later one. */
  private readonly sent = new Map<string, () => void>();
  private pending: { id: string; finish: (status: LiveToolUpdate) => void } | undefined;

  constructor(
    private readonly send: (frame: GptSessionUpdate) => boolean,
    private readonly scheduler: Scheduler | undefined,
    private readonly reportRejection: (error: unknown) => void,
  ) {}

  update(
    input: LiveConnect | undefined,
    tools: LiveTool[],
    rejected: () => void,
  ): LiveToolUpdate | Promise<LiveToolUpdate> {
    if (!input) return 'next-call';
    const config = gptDelegation({ ...input, tools });
    const id = prefix + ++this.sequence;
    this.sent.set(id, rejected);
    const { promise, resolve } = Promise.withResolvers<LiveToolUpdate>();
    this.pending?.finish('sent');
    let cancel: (() => void) | undefined;
    this.pending = {
      id,
      finish: (status) => {
        cancel?.();
        this.pending = undefined;
        resolve(status);
      },
    };
    const sent = this.transmit({
      type: gptProviderEvents.updateSession,
      event_id: id,
      session: {
        delegation: {
          type: 'responses',
          responses: { tools: config.responses.tools?.map((tool) => ({ ...tool })) ?? [] },
        },
      },
    });
    if (this.pending?.id === id) {
      if (!sent) this.pending.finish('next-call');
      else if (this.scheduler)
        cancel = this.scheduler.after(3000, () => this.pending?.finish('sent'));
      else this.pending.finish('sent');
    }
    return promise;
  }

  private transmit(frame: GptSessionUpdate): boolean {
    try {
      return this.send(frame);
    } catch {
      return false;
    }
  }

  event(type: string, event: Record<string, unknown>): boolean {
    if (type !== gptProviderEvents.sessionUpdated && type !== 'error') return false;
    const id = text((type === 'error' ? object(event['error']) : event)['client_event_id']);
    if (!id.startsWith(prefix)) return false;
    if (this.pending?.id === id)
      this.pending.finish(type === 'error' ? 'next-call' : 'current-call');
    if (type === 'error') {
      this.sent.get(id)?.();
      this.sent.delete(id);
      this.reportRejection(event['error']);
    }
    return true;
  }

  close(): void {
    this.pending?.finish('next-call');
    this.sent.clear();
  }
}
