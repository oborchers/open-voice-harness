import type { LiveEvent } from '@ovh/core/contracts';
import { object } from './protocol';

type ErrorEvent = Extract<LiveEvent, { type: 'error' }>;
export type ProviderDiagnostic = Pick<
  ErrorEvent,
  'providerType' | 'providerStatus' | 'providerMessage'
>;

export function providerDiagnostic(value: unknown): ProviderDiagnostic {
  const error = object(value);
  const type = error['type'] ?? error['status'];
  const status = error['code'] ?? error['status'];
  const message = error['message'];
  return {
    ...(typeof type === 'string' ? { providerType: type } : {}),
    ...(typeof status === 'string' || typeof status === 'number' ? { providerStatus: status } : {}),
    ...(typeof message === 'string' ? { providerMessage: message } : {}),
  };
}
