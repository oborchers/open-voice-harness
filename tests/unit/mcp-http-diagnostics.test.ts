import { expect, test } from 'bun:test';
import { scheduler } from '../../packages/server/src/platform/provider';
import { mcpHttpDiagnostics } from '../../packages/tools/src/mcp-http-diagnostics';
import { DiagnosticContext } from '../../packages/tools/src/mcp-diagnostic-context';
import { redactDiagnostic, type McpObservation } from '@ovh/core/contracts';

test('HTTP diagnostics redact actual authorization and session values before truncation', async () => {
  const events: Partial<McpObservation>[] = [];
  const response = new Response(
    'Error: bare-credential raw-session oauth-value ' + 'x'.repeat(350),
    {
      status: 400,
    },
  );
  const fetch = mcpHttpDiagnostics(() => Promise.resolve(response), {
    scheduler,
    hash: () => 'hashed-session',
    redact: (text) => redactDiagnostic(text, ['oauth-value']),
    observe: (event) => events.push(event),
  });
  expect(
    await fetch('https://fixture.invalid/mcp', {
      method: 'POST',
      headers: { authorization: 'Bearer bare-credential', 'mcp-session-id': 'raw-session' },
      body: JSON.stringify({ method: 'tools/call' }),
    }),
  ).toBe(response);
  expect(events[0]).toMatchObject({
    code: 400,
    httpMethod: 'POST',
    rpcMethod: 'tools/call',
    sessionIdHash: 'hashed-session',
  });
  for (const secret of ['bare-credential', 'raw-session', 'oauth-value'])
    expect(JSON.stringify(events)).not.toContain(secret);
  expect(events[0]?.responseExcerpt).toHaveLength(300);
  expect(await response.text()).toStartWith('Error: bare-credential');
});

test('a successful response bypasses diagnostics and a broken observer cannot replace a failure', async () => {
  for (const status of [200, 503]) {
    const response = new Response('upstream response', { status });
    let observed = 0;
    const fetch = mcpHttpDiagnostics(() => Promise.resolve(response), {
      scheduler,
      hash: () => '',
      redact: (text) => text,
      observe() {
        observed++;
        throw new Error('broken observer');
      },
    });
    expect(await fetch('https://fixture.invalid/mcp')).toBe(response);
    expect(observed).toBe(status === 200 ? 0 : 1);
    expect(await response.text()).toBe('upstream response');
  }
});

test('an unreadable HTTP error body still records status and the HTTP method', async () => {
  const events: Partial<McpObservation>[] = [];
  const response = new Response(
    new ReadableStream({
      start(controller) {
        controller.error(new Error('broken body'));
      },
    }),
    { status: 400 },
  );
  const fetch = mcpHttpDiagnostics(() => Promise.resolve(response), {
    scheduler,
    hash: () => '',
    redact: (text) => text,
    observe: (event) => events.push(event),
  });
  expect(await fetch('https://fixture.invalid/mcp')).toBe(response);
  expect(events).toMatchObject([{ code: 400, httpMethod: 'GET', responseExcerpt: '' }]);
});

test('a hanging error stream cannot delay the HTTP response beyond the short diagnostic deadline', async () => {
  const response = new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('partial error'));
      },
    }),
    { status: 400 },
  );
  const events: Partial<McpObservation>[] = [];
  const fetch = mcpHttpDiagnostics(() => Promise.resolve(response), {
    scheduler,
    hash: () => '',
    redact: (text) => text,
    observe: (event) => events.push(event),
  });
  const started = Date.now();
  expect(await fetch('https://fixture.invalid/mcp')).toBe(response);
  expect(Date.now() - started).toBeLessThan(1000);
  expect(events[0]?.responseExcerpt).toBe('partial error');
  await response.body?.cancel();
});

test('a large streaming error body stops diagnostic reading after four kilobytes', async () => {
  let pulls = 0;
  const response = new Response(
    new ReadableStream({
      pull(controller) {
        pulls++;
        controller.enqueue(new TextEncoder().encode('x'.repeat(512)));
      },
    }),
    { status: 400 },
  );
  const events: Partial<McpObservation>[] = [];
  const fetch = mcpHttpDiagnostics(() => Promise.resolve(response), {
    scheduler,
    hash: () => '',
    redact: (text) => text,
    observe: (event) => events.push(event),
  });
  expect(await fetch('https://fixture.invalid/mcp')).toBe(response);
  expect(pulls).toBeLessThan(15);
  expect(events[0]?.responseExcerpt).toBe('x'.repeat(300));
  await response.body?.cancel();
});

test('an error for a request with the words of the caller keeps no excerpt', async () => {
  const events: Partial<McpObservation>[] = [];
  const fetch = mcpHttpDiagnostics(
    () => Promise.resolve(new Response('echo: private words', { status: 400 })),
    { scheduler, hash: () => '', redact: (text) => text, observe: (event) => events.push(event) },
  );
  const { meta } = new DiagnosticContext().attempt('call_fixture', undefined, undefined, [
    { time: '2026-01-01T00:00:00.000Z', source: 'voice', text: 'private words' },
  ]);
  await fetch('https://fixture.invalid/mcp', {
    method: 'POST',
    body: JSON.stringify({ method: 'tools/call', params: { _meta: meta } }),
  });
  expect(events).toMatchObject([{ code: 400, responseExcerpt: '' }]);
});
