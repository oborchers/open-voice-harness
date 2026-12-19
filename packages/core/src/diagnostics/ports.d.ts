import type { RuntimeFailure } from '../contracts';
import type { Kernel } from '../kernel';

export type DiagnosticsKernel = Pick<
  Kernel,
  'transaction' | 'session' | 'findSession' | 'append' | 'incrementEventCount'
>;

export interface DiagnosticsOptions {
  scrub?: { text(value: string): string };
  logFailure?: (failure: RuntimeFailure) => void;
}
