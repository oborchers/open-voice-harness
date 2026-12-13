import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { pages, signInLabel } from '../../packages/server/src/ingress/auth-pages';
import { htmlPage, styleHash } from '../../packages/server/src/ingress/html-page';
import { secretForm } from '../../packages/server/src/ingress/secret-form';

const every = [
  ...[pages.signIn, pages.sessionExpired, pages.attemptExpired, pages.failed].map((page) =>
    page('Sign in'),
  ),
  pages.noAccess('Sign in'),
  pages.signedOut('Sign in'),
  pages.notAllowed('https://example.org/'),
  pages.account(0),
  secretForm([{ reference: 'a', name: 'A', store: 'keychain', set: true, time: 0 }]),
];

test('every server page loads nothing and allows only its own style', async () => {
  for (const page of every) {
    const response = htmlPage(page);
    const html = await response.text();
    const style = html.split('<style>')[1]!.split('</style>')[0]!;
    expect(styleHash).toBe('sha256-' + createHash('sha256').update(style).digest('base64'));
    expect(response.headers.get('content-security-policy')).toBe(
      `default-src 'none'; style-src '${styleHash}'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
    );
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(html).not.toMatch(/<script|<link|<img|\ssrc=|style=|url\(|@import/);
    // examples/local-service/check.sh reads at most 16 KiB of the sign-in page.
    expect(Buffer.byteLength(html)).toBeLessThan(16384);
  }
});

test('only the Google issuer is named on the button', () => {
  expect(signInLabel('https://accounts.google.com')).toBe('Continue with Google');
  expect(signInLabel('https://accounts.google.com.example.org')).toBe('Sign in');
});
