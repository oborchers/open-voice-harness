import { parseSetupInput } from '@ovh/core';
import type {
  SetupError,
  SetupInput,
  SetupIssue,
  SetupResult,
  SetupStatus,
} from '@ovh/core/contracts';
import { InvalidInput } from '@ovh/core/contracts';

export interface SetupControl {
  issue(): Promise<SetupIssue | undefined>;
  providers(): NonNullable<SetupStatus['providers']>;
  preloadVoiceDetector?(): boolean;
  write(input: SetupInput): Promise<SetupResult>;
}

export class SetupFailure extends Error {
  constructor(
    readonly code: SetupError['code'],
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function setupRequired(reason?: SetupIssue): Response {
  return setupJson(
    { error: 'Setup required', code: 'setup_required', ...(reason ? { reason } : {}) },
    503,
  );
}

function setupJson(value: SetupError | SetupStatus | SetupResult, status = 200): Response {
  return Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
}

async function setupInput(request: Request): Promise<SetupInput> {
  const sizeLimit = 8192;
  const reader = request.body?.getReader();
  if (!reader) throw new Error('Empty request');
  const bytes = new Uint8Array(sizeLimit);
  let length = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      if (length + part.value.byteLength > sizeLimit) {
        void reader.cancel().catch(() => {});
        throw new SetupFailure('body_too_large', 413, 'Setup request is too large');
      }
      bytes.set(part.value, length);
      length += part.value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  return parseSetupInput(
    JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length))),
  );
}

export async function setupRoute(
  request: Request,
  control: SetupControl,
  local: boolean,
): Promise<Response> {
  if (request.method === 'GET') {
    if (!(await control.issue()))
      return setupJson({
        status: 'ready',
        ...(control.preloadVoiceDetector?.() ? { preloadVoiceDetector: true } : {}),
      });
    const providers = local ? control.providers() : [];
    return setupJson({
      status: 'setup_required',
      ...(providers.length ? { providers } : {}),
    });
  }
  if (
    request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json'
  )
    return setupJson({ error: 'JSON content type required', code: 'invalid_content_type' }, 415);
  try {
    const input = await setupInput(request).catch((error: unknown) => {
      if (error instanceof SetupFailure) throw error;
      const reason = error instanceof InvalidInput ? error.message : 'Invalid setup request';
      throw new SetupFailure('invalid_input', 400, reason);
    });
    return setupJson(await control.write(input));
  } catch (error) {
    if (error instanceof SetupFailure)
      return setupJson({ error: error.message, code: error.code }, error.status);
    return setupJson({ error: 'Setup could not be completed', code: 'setup_failed' }, 500);
  }
}
