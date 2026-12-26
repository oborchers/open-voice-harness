import { expect, test } from 'bun:test';
import { selectRedirect } from '../../packages/tools/src/mcp-redirect';

const loopback = 'http://127.0.0.1:0/callback';
const registered = 'http://127.0.0.1:4000/callback';
const browser = 'https://harness.example.test/oauth/callback';
const signedIn = { tokens: { access_token: 'access' } };

function choose(
  grant: Parameters<typeof selectRedirect>[0]['grant'],
  options: {
    stored?: Parameters<typeof selectRedirect>[0]['stored'];
    configured?: string;
    browserRedirect?: string;
    listen?: (redirect: string) => void;
  } = {},
) {
  const listened: string[] = [];
  const selected = selectRedirect({
    source: {
      name: 'private',
      source: 'global',
      config: {
        transport: 'http',
        url: 'https://tools.example.test/mcp',
        oauth: true,
        ...(options.configured ? { oauth_redirect_uri: options.configured } : {}),
      },
    },
    runtime: {
      callback: (redirect) => {
        listened.push(redirect);
        options.listen?.(redirect);
        return { url: redirect, close: () => {} };
      },
    },
    grant,
    stored: options.stored ?? signedIn,
    fallback: loopback,
    receive: () => Promise.resolve(true),
    browserRedirect: options.browserRedirect,
  });
  return { redirect: selected.redirect, listened, grant };
}

const client = { client_id: 'fixture-client', redirect_uris: [registered] };

test('a browser address listens nowhere and keeps only a client registered for it', () => {
  const same = choose({ client, redirect: browser }, { browserRedirect: browser });
  expect(same).toMatchObject({ redirect: browser, listened: [] });
  expect(same.grant).toMatchObject({ client, browser: true });
  const other = choose({ client }, { browserRedirect: browser });
  expect(other.grant).not.toHaveProperty('client');
});

test('a sign-in in the terminal reuses the registered address of the stored one', () => {
  expect(choose({ client }).listened).toEqual([registered]);
  expect(choose({ redirect: registered }).listened).toEqual([registered]);
  expect(choose({ client }, { stored: {} }).listened).toEqual([loopback]);
  expect(choose({ client: { client_id: 'fixture-client' } }).listened).toEqual([loopback]);
  const afterBrowser = choose(
    { client, browser: true },
    { stored: { ...signedIn, browser: true } },
  );
  expect(afterBrowser.listened).toEqual([loopback]);
  expect(afterBrowser.grant).toEqual({});
});

test('a configured address replaces the registered one and its client', () => {
  const configured = 'http://127.0.0.1:5000/callback';
  const selected = choose({ client }, { configured });
  expect(selected.listened).toEqual([configured]);
  expect(selected.grant).not.toHaveProperty('client');
});

test('a busy registered port falls back to a new one, a configured one does not', () => {
  const busy = (redirect: string) => {
    if (redirect !== loopback) throw Object.assign(new Error('busy'), { code: 'EADDRINUSE' });
  };
  const selected = choose({ client }, { listen: busy });
  expect(selected.listened).toEqual([registered, loopback]);
  expect(selected.grant).not.toHaveProperty('client');
  expect(() => choose({ client }, { configured: registered, listen: busy })).toThrow('busy');
});
