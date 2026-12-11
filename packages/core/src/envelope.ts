import type {
  ExternalEnvelope,
  ExternalInput,
  ProfileText,
  TaskText,
  SessionId,
} from './contracts';
import { parseExternal } from './validation';
import type { Store } from './store';

export function externalEnvelope(
  store: Store,
  session: SessionId,
  input: ExternalInput,
): ExternalEnvelope {
  const parsed = parseExternal(input);
  store.external(session, parsed);
  return Object.freeze(parsed) as ExternalEnvelope;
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
