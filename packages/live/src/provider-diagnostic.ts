import type { LiveEvent } from '@ovh/core/contracts';
import { object } from './protocol';

type ErrorEvent = Extract<LiveEvent, { type: 'error' }>;
export type ProviderDiagnostic = Pick<
  ErrorEvent,
  'providerType' | 'providerStatus' | 'providerMessage' | 'responseId' | 'delegationId'
>;

/** The identifiers an error names, on its frame or in its body. */
export function errorTarget(frame: unknown): ProviderDiagnostic {
  const error = object(object(frame)['error']);
  const responseId = object(frame)['response_id'] ?? error['response_id'];
  const delegationId = object(frame)['delegation_id'] ?? error['delegation_id'];
  return {
    ...(typeof responseId === 'string' ? { responseId } : {}),
    ...(typeof delegationId === 'string' ? { delegationId } : {}),
  };
}

/** The backend connection closed under all its streams. Only the wording of the error says so. */
export function streamsClosed({ providerMessage }: ProviderDiagnostic): boolean {
  return /websocket closed before all active streams completed/i.test(providerMessage ?? '');
}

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
