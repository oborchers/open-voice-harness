import type { ExternalEnvelope, ExternalInput, ProfileText, SessionId } from './contracts';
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
export function profileText(text: string): ProfileText {
  return text as ProfileText;
}
