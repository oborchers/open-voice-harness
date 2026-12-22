import type { Scheduler } from '@ovh/core/contracts';

export function virtualTime() {
  let now = Date.parse('2026-12-10T12:00:00Z');
  const jobs = new Set<{ at: number; work: () => void }>();
  const scheduler: Scheduler & { now(): number } = {
    now: () => now,
    after(ms, work) {
      const job = { at: now + ms, work };
      jobs.add(job);
      return () => {
        jobs.delete(job);
      };
    },
  };
  return {
    scheduler,
    clock: { now: () => new Date(now).toISOString() },
    get pending() {
      return jobs.size;
    },
    advance(ms: number) {
      const target = now + ms;
      let steps = 0;
      for (;;) {
        const next = [...jobs].sort((a, b) => a.at - b.at)[0];
        if (!next || next.at > target) break;
        if (++steps > 10000) throw new Error('Unbounded timer loop');
        now = next.at;
        jobs.delete(next);
        next.work();
      }
      now = target;
    },
  };
}
