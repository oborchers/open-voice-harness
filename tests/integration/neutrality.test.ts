import { statusArgs, answerArgs } from '../fixtures/tool-args';
import { afterEach, expect, test } from 'bun:test';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  copyFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type {
  ExternalEnvelope,
  LiveConnect,
  Snapshot,
  Call,
  HistoryItem,
} from '@ovh/core/contracts';
import { encodeAudio, decodeAudio } from '@ovh/core/contracts';
import { recoveryProcess, recoveryBrowser, invoke } from './recovery-helper';
import type { RecoveryProcess } from './recovery-helper';
import { rpc } from './mcp-helper';
import { createToken } from '@ovh/server';
import { grantFixtureMessages } from '../fixtures/message-access';

type State = {
  startup: LiveConnect;
  injected: (ExternalEnvelope | string)[];
  audio: number[][];
  snapshot: Snapshot;
  calls: Call[];
  history: HistoryItem[];
  isolation: { emptyXdgConfiguration: boolean; keys: string[]; path: string };
};
const cleanup: (() => void | Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
function isolatedExample() {
  const root = mkdtempSync(join(tmpdir(), 'ovh-neutral-'));
  cleanup.push(() => rmSync(root, { force: true, recursive: true }));
  const home = join(root, 'home');
  mkdirSync(home);
  expect(readdirSync(home)).toEqual([]);
  const env: NodeJS.ProcessEnv = { HOME: home, LANG: 'C.UTF-8', TMPDIR: root };
  for (const key of ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME']) {
    env[key] = join(root, key.toLowerCase());
    mkdirSync(env[key]);
    expect(readdirSync(env[key])).toEqual([]);
  }
  const bin = join(root, 'bin');
  mkdirSync(bin);
  symlinkSync(process.execPath, join(bin, 'bun'));
  symlinkSync('/bin/bash', join(bin, 'bash'));
  env['PATH'] = bin;
  expect(readdirSync(bin).sort()).toEqual(['bash', 'bun']);
  const configHome = join(home, '.ovh');
  const cwd = join(configHome, 'profiles/offline');
  cpSync(resolve('examples/offline'), cwd, { recursive: true });
  for (const name of ['AGENTS.md', 'hooks.toml', 'mcp.toml'])
    copyFileSync(join(cwd, name), join(configHome, name));
  return { home: configHome, cwd, port: 0, env };
}
const state = (child: RecoveryProcess) => child.command<State>('state');
async function call(child: RecoveryProcess, name: string, input: unknown) {
  const output = await invoke(child, crypto.randomUUID(), name, input);
  expect(output.status).toBe('succeeded');
  return output.result as Record<string, unknown>;
}
async function setApprovalMode(child: RecoveryProcess, mode: 'ask' | 'auto') {
  const response = await fetch(child.url + 'v1/settings/approvals', {
    method: 'PUT',
    headers: { Origin: new URL(child.url).origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode }),
  });
  expect(response.status).toBe(200);
}
function activity(
  browser: ReturnType<typeof recoveryBrowser>,
  welcome: Snapshot['session'],
  speaking: boolean,
) {
  browser.ws.send(
    JSON.stringify({
      type: 'activity',
      speaking,
      playbackEpoch: welcome.playbackEpoch,
      probability: speaking ? 1 : 0,
      time: Date.now(),
      clientGen: welcome.clientGen,
      providerGen: welcome.providerGen,
    }),
  );
}
async function backchannel(
  child: RecoveryProcess,
  browser: ReturnType<typeof recoveryBrowser>,
  bearer: string,
) {
  const request = (method: string, params: Record<string, unknown>) =>
    rpc(child.url, method, params, true, { Authorization: 'Bearer ' + bearer });
  const session = (await state(child)).snapshot.session;
  activity(browser, session, true);
  await child.command('flush');
  const notice = await request('tools/call', {
    name: 'notify',
    arguments: {
      sender: 'plain-client',
      text: 'Portable notification',
      priority: 'pause',
      idempotency_key: 'portable-notice',
    },
  });
  const noticeId = String(notice.result['taskId']);
  expect(noticeId).toStartWith('msg_');
  await Bun.sleep(650);
  expect(
    (await state(child)).injected.filter(
      (value) => typeof value !== 'string' && value.kind === 'notify',
    ),
  ).toHaveLength(0);
  await call(child, 'message_resume', {});
  activity(browser, session, false);
  await child.command('flush');
  // Before the 500 ms pause no report may be injected.
  await Bun.sleep(150);
  expect(
    (await state(child)).injected.filter(
      (value) => typeof value !== 'string' && value.kind === 'notify',
    ),
  ).toHaveLength(0);
  await Bun.sleep(650);
  // User silence alone cannot interrupt output still queued in the client.
  expect(
    (await state(child)).injected.filter(
      (value) => typeof value !== 'string' && value.kind === 'notify',
    ),
  ).toHaveLength(0);
  await child.command('event', {
    type: 'audio',
    segment: 1,
    position: 2,
    audio: Buffer.from(new Int16Array([300, -100]).buffer).toString('base64'),
    attribution: 'unknown',
  });
  browser.ws.send(
    JSON.stringify({
      type: 'diagnostic',
      clientGen: session.clientGen,
      providerGen: session.providerGen,
      playbackEpoch: session.playbackEpoch,
      time: Date.now(),
      queueSamples: 0,
    }),
  );
  await child.command('flush');
  await Bun.sleep(150);
  expect(
    (await state(child)).injected.filter(
      (value) => typeof value !== 'string' && value.kind === 'notify',
    ),
  ).toHaveLength(0);
  await Bun.sleep(650);
  const parts = (await state(child)).injected.filter(
    (value): value is ExternalEnvelope => typeof value !== 'string' && value.kind === 'notify',
  );
  expect(parts.map((part) => part.text).join('')).toContain('Portable notification');
  for (const part of parts)
    await child.command('event', { type: 'injectAck', id: part.id, mode: 'spoken' });
  const notification = await request('tasks/get', { taskId: noticeId });
  // Acceptance does not claim that anyone heard the fake audio.
  expect(notification.result['status']).toBe('working');
  // Synthetic attribution plus a socket receipt test the completion contract, not acoustics.
  const attemptId = parts[0]!.id.replace(/_0$/, '');
  const evidence = {
    accepted: true,
    attribution: 'observed',
    endConfirmed: true,
    deviceKnown: true,
    uninterrupted: true,
    segment: 1,
    start: 0,
    end: 2,
    rendered: 2,
  };
  await child.command('event', { type: 'deliveryEvidence', attemptId, evidence });
  browser.ws.send(
    JSON.stringify({
      type: 'receipt',
      progress: {
        clientGen: session.clientGen,
        providerGen: session.providerGen,
        playbackEpoch: session.playbackEpoch,
        segment: 1,
        received: 2,
        rendered: 2,
        discarded: 0,
        missing: 0,
        concealed: 0,
        state: 'running',
        status: 'uncertain',
        samplePosition: 2,
        positionConfidence: 'exact',
        evidence: {
          attribution: 'observed',
          endConfirmed: true,
          deviceKnown: true,
          uninterrupted: true,
        },
      },
    }),
  );
  await child.command('flush');
  expect((await request('tasks/get', { taskId: noticeId })).result['status']).toBe('completed');
  const ask = await request('tools/call', {
    name: 'ask',
    arguments: {
      sender: 'plain-client',
      question: 'Choose a branch',
      idempotency_key: 'portable-ask',
    },
  });
  const askId = String(ask.result['taskId']);
  expect((await request('tasks/get', { taskId: askId })).result['status']).toBe('working');
  await call(child, 'message_resume', {});
  await Bun.sleep(850);
  expect(
    (await state(child)).injected
      .filter((value) => typeof value !== 'string' && value.kind === 'ask')
      .map((value) => (value as ExternalEnvelope).text)
      .join(''),
  ).toContain('Choose a branch');
  await call(child, 'answer', answerArgs(askId, { text: 'Use main' }));
  expect((await request('tasks/get', { taskId: askId })).result['status']).toBe('completed');
  expect(
    JSON.stringify(
      (
        await request('tools/call', {
          name: 'messages/get',
          arguments: { message_id: askId },
        })
      ).result,
    ),
  ).toContain('Use main');
}

test('example profile proves every core seam in a real process with empty HOME and XDG and only Bun and bash on PATH', async () => {
  const options = isolatedExample();
  const child = await recoveryProcess(options, {
    entry: 'tests/integration/neutrality-runtime.ts',
    env: options.env,
  });
  cleanup.push(() => child.kill());
  const browser = recoveryBrowser(child.url);
  cleanup.push(() => browser.ws.close());
  browser.ws.binaryType = 'arraybuffer';
  const output = new Promise<Uint8Array>((receive) =>
    browser.ws.addEventListener('message', ({ data }) => {
      if (data instanceof ArrayBuffer) receive(new Uint8Array(data));
    }),
  );
  const welcome = await browser.hello();
  const initial = await state(child);
  expect(initial.isolation.emptyXdgConfiguration).toBe(true);
  expect(initial.isolation.path).toBe(options.env['PATH']!);
  expect(initial.isolation.keys).toEqual([
    'HOME',
    'LANG',
    'PATH',
    'TMPDIR',
    'XDG_CACHE_HOME',
    'XDG_CONFIG_HOME',
    'XDG_DATA_HOME',
    'XDG_STATE_HOME',
  ]);
  expect(initial.startup.instructions).toContain('Report only effects confirmed by tools');
  expect(initial.startup.instructions).toContain('greeting');
  expect(initial.startup.instructions).not.toContain('Say hello and explain');
  expect((await fetch(child.url)).status).toBe(200);
  browser.ws.send(
    encodeAudio({
      header: {
        version: 1,
        sampleRate: 24000,
        clientGen: welcome.clientGen,
        providerGen: welcome.providerGen,
        playbackEpoch: welcome.playbackEpoch,
        segment: 1,
        position: 0,
        samples: 3,
      },
      samples: new Int16Array([100, -200, 300]),
    }),
  );
  await child.command('flush');
  expect((await state(child)).audio).toEqual([[100, -200, 300]]);
  await child.command('event', { type: 'transcript', role: 'user', text: 'Hello offline' });
  await child.command('event', {
    type: 'transcript',
    role: 'assistant',
    text: 'Hello from the fake adapter',
  });
  await child.command('event', {
    type: 'audio',
    segment: 1,
    position: 0,
    audio: Buffer.from(new Int16Array([300, -100]).buffer).toString('base64'),
    attribution: 'unknown',
  });
  expect([...decodeAudio(await output).samples]).toEqual([300, -100]);
  expect((await state(child)).history).toMatchObject([
    { role: 'user', text: 'Hello offline' },
    {
      role: 'assistant',
      text: 'Hello from the fake adapter',
    },
  ]);
  await setApprovalMode(child, 'auto');
  await call(child, 'write', { path: 'allowed.txt', text: 'portable effect' });
  expect(await call(child, 'read', { path: 'allowed.txt', offset: 0, limit: 100 })).toMatchObject({
    text: 'portable effect',
  });
  expect(
    (await invoke(child, 'denied', 'write', { path: 'blocked.txt', text: 'must not run' })).status,
  ).toBe('denied');
  expect(existsSync(join(options.cwd, 'blocked.txt'))).toBe(false);
  expect(await call(child, 'bash', { command: 'printf portable-shell' })).toMatchObject({
    stdout: 'portable-shell',
    exitCode: 0,
  });
  await setApprovalMode(child, 'ask');
  expect(JSON.stringify(await call(child, 'skills_list', { offset: 0 }))).toContain('greeting');
  expect(
    JSON.stringify(await call(child, 'skill_load', { name: 'greeting', resource: null })),
  ).toContain('Say hello and explain');
  for (const server of ['fixture', 'second']) {
    await call(child, 'mcp_discover', { server });
    expect(
      JSON.stringify(
        await call(child, 'mcp_call', {
          name: server + '__echo',
          arguments: '{"text":"portable MCP"}',
        }),
      ),
    ).toContain('portable MCP');
  }
  const bearer = createToken(options, 'plain-client');
  grantFixtureMessages(options, bearer, initial.snapshot.session.id);
  await backchannel(child, browser, bearer);
  await call(child, 'agent_start', { agent: 'assistant' });
  const task = await call(child, 'agent_submit', {
    agent: 'assistant',
    prompt: 'Complete local work',
    idempotency_key: 'portable-agent',
  });
  const taskId = String(task['taskId']);
  // ACP completion is asynchronous. Status is a real tool call through the dispatcher.
  await Bun.sleep(100);
  expect(await call(child, 'status', statusArgs(taskId))).toMatchObject({
    state: 'completed',
    output: 'Offline agent completed.',
  });
  expect((await state(child)).calls.some((entry) => entry.state === 'denied')).toBe(true);
}, 15000);
