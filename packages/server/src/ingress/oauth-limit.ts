import type { RemoteOAuthConfig } from '@ovh/core/contracts';

const minute = 60_000;

export function oauthLimit(settings: RemoteOAuthConfig, now: () => number) {
  // All requests may come from the same TLS proxy. Headers cannot supply a trusted peer.
  const limits = new Map([
    ['/authorize', settings.authorize_per_minute ?? 60],
    ['/register', settings.register_per_minute ?? 12],
    ['/token', settings.token_per_minute ?? 60],
    ['/revoke', settings.revoke_per_minute ?? 60],
  ]);
  let window = -1;
  const counts = new Map<string, number>();
  return (path: string): Response | undefined => {
    const limit = limits.get(path);
    if (!limit) return;
    const time = now();
    const current = Math.floor(time / minute);
    if (window !== current) {
      window = current;
      counts.clear();
    }
    const count = counts.get(path) ?? 0;
    if (count < limit) {
      counts.set(path, count + 1);
      return;
    }
    return Response.json(
      { error: 'too_many_requests', error_description: 'OAuth request limit exceeded' },
      {
        status: 429,
        headers: {
          'Retry-After': String(Math.ceil((minute - (time % minute)) / 1000)),
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
        },
      },
    );
  };
}
