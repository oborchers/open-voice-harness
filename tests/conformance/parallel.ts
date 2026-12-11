import { expect, test } from 'bun:test';
import type { AgentBackend, AgentSubmission } from '@ovh/core/contracts';

/** A controllable peer proves isolation while both prompts are outstanding. */
export function parallelBackendConformance(
  name: string,
  create: () => {
    backend: AgentBackend;
    input(n: number): AgentSubmission;
    connect(): Promise<void>;
    settle(): Promise<void>;
    output(index: number, text: string): void;
    finish(index: number, reason: string): Promise<void>;
    lose(index: number): void;
    submissions(): number;
  },
): void {
  test(`${name}: two parallel prompts isolate output, cancellation, retry and loss`, async () => {
    const probe = create();
    const first = probe.input(1),
      second = probe.input(2);
    try {
      await probe.connect();
      const accepted = await probe.backend.submit(first);
      await probe.backend.submit(second);
      await probe.settle();
      expect(probe.submissions()).toBe(2);
      expect(await probe.backend.status(first.taskId)).toBe('running');
      expect(await probe.backend.status(second.taskId)).toBe('running');
      expect(await probe.backend.submit(first)).toEqual(accepted);
      probe.output(0, 'First result');
      probe.output(1, 'Second result');
      expect((await probe.backend.result(first.taskId)).output).toBe('First result');
      expect((await probe.backend.result(second.taskId)).output).toBe('Second result');
      await probe.backend.cancel(first.taskId);
      expect(await probe.backend.status(second.taskId)).toBe('running');
      await probe.finish(0, 'cancelled');
      expect(await probe.backend.status(first.taskId)).toBe('cancelled');
      probe.lose(1);
      await probe.settle();
      expect(await probe.backend.status(second.taskId)).toBe('unknown');
      expect(await probe.backend.submit(first)).toEqual(accepted);
      expect(probe.submissions()).toBe(2);
    } finally {
      probe.backend.close();
    }
  });
}
