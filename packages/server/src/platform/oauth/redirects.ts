const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);

function callback(value: string): URL | undefined {
  const authority = /^https?:\/\/([^/?#]+)(?:[/?]|$)/i.exec(value)?.[1];
  if (!authority || authority.includes('@') || /[\s\p{Cc}#\\]/u.test(value)) return;
  const url = new URL(value);
  if (url.hostname.includes(';')) return;
  if (url.protocol === 'https:' || loopback.has(url.hostname)) return url;
}

function safeCallback(value: string): URL | undefined {
  try {
    return callback(value);
  } catch {
    return undefined;
  }
}

export function oauthRedirects(configured: readonly string[]) {
  for (const uri of configured)
    if (!safeCallback(uri))
      throw new Error('Remote OAuth redirect URIs require HTTPS or HTTP loopback');
  return {
    registration(uri: string): boolean {
      return configured.some((allowed) => matches(uri, allowed));
    },
    authorization(uri: string, registered: readonly string[]): boolean {
      return (
        configured.some((allowed) => matches(uri, allowed)) &&
        registered.some((allowed) => matches(uri, allowed))
      );
    },
  };
}

function matches(requested: string, registered: string): boolean {
  const url = safeCallback(requested);
  if (!url) return false;
  if (requested === registered) return true;
  if (url.protocol !== 'http:') return false;
  const expected = new URL(registered);
  return (
    url.protocol === expected.protocol &&
    url.hostname === expected.hostname &&
    url.pathname === expected.pathname &&
    url.search === expected.search
  );
}
