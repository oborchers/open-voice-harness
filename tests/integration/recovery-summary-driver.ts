import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import type { start } from '@ovh/server';
import { FakeSummarizer } from '@ovh/live';
import { ConversationSummaryWorker } from '../../packages/server/src/ingress/conversation-summary';

// Synthetic prices test reservation accounting, never a provider invoice.
export function summaryDriver(ports: {
  runtime: ReturnType<typeof start>;
  cwd: string;
  event: (name: string, value: unknown) => void;
  park: (name: string, value: unknown) => void;
}) {
  const { runtime, cwd, event, park } = ports;
  const id = runtime.store.events(0)[0]!.sessionId;
  let worker: ConversationSummaryWorker | undefined;
  const jobs = new Set<{ ms: number; work(): void }>();
  const unsubscribe = runtime.store.subscribe((value) => {
    if (value.type === 'summary.updated') event('summary:updated', value.data);
  });
  function startWorker(hold: boolean, afterSave: boolean) {
    const fake = new FakeSummarizer();
    if (afterSave) {
      const save = runtime.store.conversation.save.bind(runtime.store.conversation);
      runtime.store.conversation.save = (...args) => {
        save(...args);
        park('summary:saved', { through: args[1] });
      };
    }
    worker = new ConversationSummaryWorker({
      store: runtime.store,
      id,
      config: { adapter: 'fake', maxUsdPerHour: 0.01, debounceSeconds: 0 },
      pricing: { model: 'checkpoint', quote: () => 0.01, cost: () => 0.004 },
      model: {
        summarize(input, signal) {
          appendFileSync(join(cwd, 'summary-effects'), input.id + '\n');
          event('summary:requested', { id: input.id, text: input.text });
          return hold ? new Promise(() => {}) : fake.summarize(input, signal);
        },
      },
      scheduler: {
        after(ms, work) {
          const job = { ms, work };
          jobs.add(job);
          return () => {
            jobs.delete(job);
          };
        },
      },
    });
    worker.start();
  }
  return {
    command(op: string, args: Record<string, unknown>) {
      switch (op) {
        case 'summary-append':
          runtime.store.conversation.append(id, 'user', String(args['text']));
          return null;
        case 'summary-start':
          startWorker(args['hold'] === true, args['afterSave'] === true);
          return null;
        case 'summary-run': {
          const job = [...jobs].sort((a, b) => a.ms - b.ms)[0];
          if (job) {
            jobs.delete(job);
            job.work();
          }
          return null;
        }
        default:
          throw new Error('Unknown summary checkpoint: ' + op);
      }
    },
    read: () => ({
      memory: runtime.store.conversation.read(id),
      pending: runtime.store.conversation.pending(id),
    }),
    close() {
      worker?.close();
      unsubscribe();
    },
  };
}
