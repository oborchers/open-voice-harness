/** Best-effort masking of obvious credential forms in adapter-supplied status text. */
export function activityText(value: string): string {
  return value
    .replace(/\b(authorization\s*[:=]\s*)(?:Bearer|Basic)?\s*[^\s"'`,;]+/gi, '$1[redacted]')
    .replace(/\b(Bearer\s+)[^\s"'`,;]+/gi, '$1[redacted]')
    .replace(
      /((?:api[_-]?key|access[_-]?token|token|password|secret|key)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s`,;]+)/gi,
      '$1[redacted]',
    )
    .replace(
      /(--(?:api[_-]?key|access[_-]?token|token|password|secret|key)\s+)(?:"[^"]*"|'[^']*'|[^\s`,;]+)/gi,
      '$1[redacted]',
    )
    .replace(/\bsk-[a-zA-Z0-9_-]{12,}/g, '[redacted]');
}
