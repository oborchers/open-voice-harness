import type { Scheduler } from './ports';

/** Use up to 25% jitter to spread retries. Deterministic schedulers use the full delay. */
export function retryDelay(attempt: number, scheduler: Scheduler, initialMs = 250): number {
  const delay = Math.min(30000, initialMs * 2 ** attempt);
  return Math.round(delay * (0.75 + 0.25 * (scheduler.random?.() ?? 1)));
}
