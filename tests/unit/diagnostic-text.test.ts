import { expect, test } from 'bun:test';
import { redactDiagnostic, redactDiagnosticData } from '@ovh/core/contracts';

test('a long uninterrupted answer keeps its text and masks URL credentials at the end', () => {
  const answer = 'Antwort'.repeat(8000);
  const suffix = ' HTTPS://reader:fixture@example.org/report';
  expect(redactDiagnosticData({ answer: answer + suffix })).toEqual({
    answer: answer + ' HTTPS://[redacted]@example.org/report',
  });
});

test('scheme prefixes survive redaction, including after digits and punctuation', () => {
  const text = '42+.-git+v2.test-x://reader@host a://one@b/c z://two@d';
  expect(redactDiagnostic(text)).toBe(
    '42+.-git+v2.test-x://[redacted]@host a://[redacted]@b/c z://[redacted]@d',
  );
  const unchanged = '42+.-://name@host a://host/email@example.org plain@example.org a://missing';
  expect(redactDiagnostic(unchanged)).toBe(unchanged);
});
