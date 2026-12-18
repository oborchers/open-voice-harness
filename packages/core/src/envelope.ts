import type {
  ExternalEnvelope,
  ExternalInput,
  ProfileText,
  TaskText,
  SessionId,
} from './contracts';
import { parseExternal } from './validation';

interface ExternalInputPort {
  external(id: SessionId, data: unknown): void;
}

export function externalEnvelope(
  store: ExternalInputPort,
  session: SessionId,
  input: ExternalInput,
): ExternalEnvelope {
  const parsed = storedExternalEnvelope(input);
  store.external(session, parsed);
  return parsed;
}
/** Quote material already stored by its owner without writing a second copy to the event log. */
export function storedExternalEnvelope(input: ExternalInput): ExternalEnvelope {
  return Object.freeze(parseExternal(input)) as ExternalEnvelope;
}
/** Server-owned transient material, validated at the same brand boundary without transcript duplication. */
export function internalEnvelope(input: Omit<ExternalInput, 'source' | 'kind'>): ExternalEnvelope {
  return Object.freeze(
    parseExternal({ ...input, source: 'runtime', kind: 'internal' }),
  ) as ExternalEnvelope;
}
export function profileText(text: string): ProfileText {
  return text as ProfileText;
}

/** Model/user task material is never profile instruction text. */
export function taskText(text: string): TaskText {
  return text as TaskText;
}
