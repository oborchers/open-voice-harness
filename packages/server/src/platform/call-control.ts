import type { CallEnd } from '@ovh/core/contracts';
import { runningLocalControl } from './server-lock';

export async function endRunningCall(home: string, token: string | undefined): Promise<CallEnd> {
  const url = await runningLocalControl(home);
  if (!url) throw new Error('No running OVH server with a local listener for this home.');
  const response = await fetch(new URL('/v1/call/end', url), {
    method: 'POST',
    signal: AbortSignal.timeout(5000),
    redirect: 'error',
    proxy: false,
    ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
  });
  if (response.status === 401)
    throw new Error('Set OVH_CALL_TOKEN or the configured auth.token_env to a valid local token.');
  if (!response.ok)
    throw new Error(`The local server could not end the call (HTTP ${response.status}).`);
  const result = (await response.json()) as Partial<CallEnd>;
  if (typeof result?.ended !== 'boolean')
    throw new Error('Invalid response from the local server.');
  return { ended: result.ended };
}
