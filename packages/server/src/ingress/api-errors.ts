import {
  Conflict,
  MessageAccessDenied,
  VoiceInactive,
  RequestAnswerConflict,
  CursorExpired,
  ConversationMissing,
  ConversationFolderConflict,
  ConversationFolderMissing,
} from '@ovh/core';
import type { Store } from '@ovh/core';
import { InputError, runtimeErrorClass, type SessionId } from '@ovh/core/contracts';
import { ConversationBusy, type ConversationControl } from './conversation-api';

export class ServiceUnavailable extends Error {}
const json = (value: unknown, status = 200) => Response.json(value, { status });
export function revoked(): Response {
  return json({ error: 'Credential expired or revoked' }, 401);
}

export function apiError(
  error: unknown,
  options: { store: Store; conversations?: ConversationControl; sessionId: SessionId },
): Response {
  if (error instanceof VoiceInactive) return json(error.result(), 409);
  if (error instanceof MessageAccessDenied) return json({ error: error.message }, 403);
  if (error instanceof ConversationBusy)
    return json({ error: error.message, tasks: error.tasks }, 409);
  if (error instanceof RequestAnswerConflict)
    return json({ error: `Bereits beantwortet: ${error.choice}` }, 409);
  const status =
    error instanceof Conflict || error instanceof ConversationFolderConflict
      ? 409
      : error instanceof CursorExpired
        ? 410
        : error instanceof ConversationMissing || error instanceof ConversationFolderMissing
          ? 404
          : error instanceof ServiceUnavailable
            ? 503
            : error instanceof InputError
              ? 400
              : 500;
  if (status === 500) {
    options.store.runtimeFailure(options.conversations?.current() ?? options.sessionId, {
      category: 'internal',
      location: 'api.request',
      errorClass: runtimeErrorClass(error),
    });
    return json({ error: 'Internal server error' }, status);
  }
  return json({ error: (error as Error).message }, status);
}
