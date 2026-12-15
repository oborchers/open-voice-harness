const hidden = '[redacted]';
// Scan each run of possible scheme characters once. Preserve any digits or
// punctuation before its first letter, where the scheme can actually start.
const urlUserInfo = /(?<![a-z0-9+.-])([0-9+.-]*[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi;
const secretField =
  /^(?:authorization|(?:set[-_]?)?cookie|(?:.*[-_])?(?:token|password|credential|secret|api[-_]?key|client[-_]?secret|private[-_]?key|refresh[-_]?token|access[-_]?token|resume[-_]?token))$/i;

export function redactDiagnostic(text: string, secrets: Iterable<string> = []): string {
  const values = new Set<string>();
  for (const secret of secrets) {
    if (!secret) continue;
    values.add(secret);
    values.add(encodeURIComponent(secret));
    values.add(JSON.stringify(secret).slice(1, -1));
  }
  if (values.size) {
    const escape = String.fromCharCode(0x5c);
    const alternatives = [...values]
      .sort((a, b) => b.length - a.length)
      .map((value) => {
        const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, (char) => escape + char);
        return value.length < 8 ? /(?<![\w-])/.source + escaped + /(?![\w-])/.source : escaped;
      });
    text = text.replace(new RegExp(alternatives.join('|'), 'g'), hidden);
  }
  return text
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g, hidden)
    .replace(/(\bauthorization["']?\s*[:=]\s*["']?)Basic\s+[^\s"',;<>]+/gi, '$1[redacted]')
    .replace(/\bBearer\s+(?!token\b)[^\s"',;<>]+/gi, hidden)
    .replace(/\b(?:sk[-_]|AIza|gh[pousr]_|github_pat_)[a-zA-Z0-9_-]{12,}/g, hidden)
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, hidden)
    .replace(/(?<![\w-])[A-Za-z0-9_-]{43}(?![\w-])/g, hidden)
    .replace(urlUserInfo, '$1[redacted]@')
    .replace(
      /\b(api[_ -]?key|client[_ -]?secret|password|access[_ -]?token|refresh[_ -]?token|resume[_ -]?token|authorization|cookie|secret|token)(["']?\s*[:=]\s*)("[^"\r\n]*"|'[^'\r\n]*'|[^\s"',;&}]+)/gi,
      (_match, field: string, separator: string, value: string) => {
        if (field.toLowerCase() === 'token' && /^tok_[0-9A-Z]{26}$/.test(value))
          return field + separator + value;
        return field + separator + hidden;
      },
    );
}

/** Scrub structured diagnostics without rewriting identifiers or changing their types. */
export function redactDiagnosticData(value: unknown, secrets: Iterable<string> = []): unknown {
  if (typeof value === 'string') return redactDiagnostic(value, secrets);
  if (Array.isArray(value)) return value.map((child) => redactDiagnosticData(child, secrets));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([field, child]) => [
      redactDiagnostic(field, secrets),
      secretField.test(field) ? hidden : redactDiagnosticData(child, secrets),
    ]),
  );
}

export function diagnosticPreview(text: string): string {
  const bytes = new TextEncoder().encode(text);
  return bytes.length <= 2048 ? text : new TextDecoder().decode(bytes.subarray(0, 2048));
}

export function diagnosticMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : typeof error === 'string'
      ? error
      : 'Unknown error';
}
