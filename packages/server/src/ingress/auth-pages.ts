// Texts of the sign-in pages. None of them reveals who may sign in.
import { timeHtml } from './html-page';

const signInLink = (label: string, returnTo?: string) => {
  const query = returnTo ? `?returnTo=${encodeURIComponent(returnTo)}` : '';
  return `<a class="action" href="/auth/login${query}">${label}</a>`;
};

/** The button names the provider only where the issuer identifies it beyond doubt. */
export function signInLabel(issuer: string): string {
  return new URL(issuer).host === 'accounts.google.com' ? 'Continue with Google' : 'Sign in';
}

export const pages = {
  signIn: (label: string, returnTo?: string) => ({
    title: 'Sign in',
    heading: 'Open Voice Harness',
    body: `<p>Talk with your computer and manage agents by voice.</p>${signInLink(label, returnTo)}`,
  }),
  sessionExpired: (label: string, returnTo?: string) => ({
    title: 'Sign-in expired',
    heading: 'Sign-in expired',
    body: `<p>Sign in again to continue.</p>${signInLink(label, returnTo)}`,
  }),
  attemptExpired: (label: string) => ({
    title: 'Sign-in expired',
    heading: 'Sign-in expired',
    body: `<p>This sign-in attempt is no longer valid. Please start again.</p>${signInLink(label)}`,
  }),
  failed: (label: string) => ({
    title: 'Sign-in failed',
    heading: 'Sign-in failed',
    body: `<p>Something went wrong during sign-in. Please try again.</p>${signInLink(label)}`,
  }),
  noAccess: (label: string) => ({
    title: 'No access',
    heading: 'No access',
    body: `<p>This account cannot sign in here. Use a different account.</p>${signInLink(label)}`,
  }),
  notAllowed: (home: string) => ({
    title: 'Request not allowed',
    heading: 'Request not allowed',
    body: `<p>Open the app at its own address and try again.</p><a class="action" href="${home}">Open the app</a>`,
  }),
  signedOut: (label: string) => ({
    title: 'Signed out',
    heading: 'Signed out',
    body: `<p>You are signed out of Open Voice Harness.</p>${signInLink(label)}`,
  }),
  account: (deadline: number) => ({
    title: 'Signed in',
    heading: 'Signed in',
    body: `<p>Sign-in remains active while you use the page or audio. Sign in again by ${timeHtml(deadline)}.</p><form method="post" action="/auth/logout"><button class="action">Sign out</button></form><a class="secondary" href="/">Conversation</a>`,
  }),
};
