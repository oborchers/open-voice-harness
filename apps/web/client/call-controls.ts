import { redactDiagnostic } from '@ovh/core/contracts';
import type { AudioControl, AudioWelcome } from '@ovh/core/contracts';

type Generations = Pick<AudioWelcome, 'clientGen' | 'providerGen' | 'playbackEpoch'>;
type BrowserError = Extract<AudioControl, { type: 'browser_error' }>;

/** A browser error as bounded packets of at most 4096 characters. */
export function browserErrorControls(
  kind: BrowserError['kind'],
  message: string,
  id: string,
  generations: Generations,
): BrowserError[] {
  const text = redactDiagnostic(message);
  const parts: BrowserError[] = [];
  for (let offset = 0; offset < text.length; offset += 4096)
    parts.push({
      type: 'browser_error',
      ...generations,
      kind,
      id,
      message: text.slice(offset, offset + 4096),
      part: parts.length,
    });
  return parts;
}

/** How a call ends, from the reason it ends with. A leaving page keeps the call on the server. */
export function endPlan(reason: string, socketReady: boolean, reconnecting: boolean) {
  const leaving = reason === 'leaving';
  return {
    leaving,
    finishLink: !leaving && (socketReady || reason === 'ended'),
    cancelReconnect: reason === 'ended' && reconnecting,
  };
}
