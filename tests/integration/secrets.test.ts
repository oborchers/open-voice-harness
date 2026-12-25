import { agentLaunchEnvironment } from '@ovh/live';
import { liveRegistry } from '../../packages/server/src/bootstrap/live-registry';
import { afterEach, expect, test, spyOn } from 'bun:test';
import { rejects } from '../rejections';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  statSync,
  chmodSync,
  symlinkSync,
  rmSync,
  readdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start } from '@ovh/server';
import { secretStore } from '../../packages/server/src/platform/secrets';
import { liveSecrets, summarySecrets } from '../../packages/server/src/bootstrap/secrets';
import {
  readRestrictedFile,
  createRestrictedFile,
} from '../../packages/server/src/platform/restricted-file';
import { gptSockets } from '../live/transport';
import { summaryTransport } from '../../packages/server/src/platform/summary';
import { effectiveConfig } from '@ovh/core';
const clean: (() => void)[] = [];
afterEach(() => {
  clean.reverse().forEach((fn) => fn());
  clean.length = 0;
});
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'ovh-secret-test-'));
  clean.push(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  mkdirSync(home, { mode: 0o700 });
  return { home, cwd: root, port: 0 };
}
const gpt = liveRegistry().definitions.find(
  ({ descriptor }) => descriptor.id === 'gpt-live',
)!.descriptor;

test('file roundtrip persists, replaces atomically and rejects loose permissions and symlinks', async () => {
  const options = setup();
  const store = secretStore('file', options);
  expect(await store.get('openai')).toBeUndefined();
  await store.set('openai', 'sentinel');
  await store.set('openai', 'replacement');
  expect(await secretStore('file', options).get('openai')).toBe('replacement');
  const directory = join(options.home, 'secrets');
  const path = join(directory, readdirSync(directory)[0]!);
  expect(statSync(directory).mode & 0o777).toBe(0o700);
  expect(statSync(path).mode & 0o777).toBe(0o600);
  chmodSync(path, 0o644);
  expect(store.get('openai')).rejects.toThrow('file: unavailable');
  expect(store.set('openai', 'no')).rejects.toThrow('file: unavailable');
  chmodSync(path, 0o600);
  chmodSync(directory, 0o755);
  expect(() => readRestrictedFile(path)).toThrow('permissions');
  chmodSync(directory, 0o700);
  const linked = join(directory, 'linked');
  symlinkSync(path, linked);
  expect(() => readRestrictedFile(linked)).toThrow('permissions');
  expect(() => createRestrictedFile(linked, 'no')).toThrow('permissions');
  expect(() => readRestrictedFile(directory)).toThrow('permissions');
});
test('CLI requires explicit stdin, rejects value arguments, never echoes and persists without newline', async () => {
  const options = setup();
  writeFileSync(
    join(options.home, 'config.toml'),
    'config_version=1\n[profile]\nsecret_store="file"\n',
  );
  const execute = async (args: string[], input: string) => {
    const child = Bun.spawn(
      [
        process.execPath,
        'apps/cli/index.ts',
        'secrets',
        'set',
        'openai',
        ...args,
        '--home',
        options.home,
      ],
      {
        stdin: new Blob([input]),
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );
    return {
      exit: await child.exited,
      text: (await new Response(child.stdout).text()) + (await new Response(child.stderr).text()),
    };
  };
  const saved = await execute(['--stdin'], 'cli-sentinel\n');
  expect(saved).toEqual({ exit: 0, text: 'Secret stored.\n' });
  expect(await secretStore('file', options).get('openai')).toBe('cli-sentinel');
  const noTerminal = await execute([], 'cli-sentinel');
  expect(noTerminal.exit).toBe(1);
  expect(noTerminal.text).toContain('--stdin');
  const empty = await execute(['--stdin'], '');
  expect(empty.text).toContain('empty');
  const argument = await execute(['cli-sentinel'], '');
  expect(argument.exit).toBe(1);
  // Unknown CLI options currently echo their name. Secret command validates before generic parsing.
  expect(argument.text).not.toContain('cli-sentinel');
});
test('bootstrap reference resolves lazily for provider use, values stay out of responses, events and files', async () => {
  const options = setup();
  const sentinel = 'ovh-test-value-73-secret';
  await secretStore('file', options).set('openai', sentinel);
  writeFileSync(
    join(options.home, 'config.toml'),
    'config_version=1\n[profile]\nsecret_store="file"\n[profile.live.adapters.gpt-live]\n[profile.live.adapters.gpt-live.secrets]\napi_key = "secret:openai"\n[profile.summary]\nadapter="responses"\napi_key="secret:openai"\n',
  );
  const logs: unknown[] = [];
  const log = spyOn(console, 'log').mockImplementation((...args) => {
    logs.push(args);
  });
  clean.push(() => log.mockRestore());
  const runtime = start(options);
  clean.push(() => runtime.close());
  const key = summarySecrets(runtime.config.values.profile, options).resolve;
  const transport = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(
      (_input: URL | RequestInfo, init?: RequestInit) => {
        expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${sentinel}`);
        return Promise.resolve(Response.json({ ok: true }));
      },
      { preconnect() {} },
    ),
  );
  const summary = summaryTransport(key, 'https://example.com/summary');
  expect(await summary.send('{}', new AbortController().signal)).toEqual({ ok: true });
  transport.mockRestore();
  const config = await (await fetch(runtime.url + 'v1/config/effective')).text();
  const openapi = await (await fetch(runtime.url + 'v1/openapi.json')).text();
  const state = await (await fetch(runtime.url + 'v1/session')).text();
  expect(config).not.toContain('secret:openai');
  for (const text of [config, openapi, state, JSON.stringify(logs)])
    expect(text).not.toContain(sentinel);
  // No credential is stored in the runtime database or its log sidecars.
  for (const file of readdirSync(join(options.home, 'state'))) {
    if (statSync(join(options.home, 'state', file)).isFile())
      expect(readFileSync(join(options.home, 'state', file)).includes(Buffer.from(sentinel))).toBe(
        false,
      );
  }
  const profile = structuredClone(runtime.config.values.profile);
  profile.live.adapters!['gpt-live']!.secrets!.api_key = 'secret:missing';
  const missing = liveSecrets(profile, gpt, options).resolve;
  expect(missing('api_key')()).rejects.toThrow('Credential unavailable for live.gpt-live.api_key');
});
test('environment and store credential references resolve without modifying config', async () => {
  const options = setup();
  process.env['OVH_TEST_ENV'] = 'env-sentinel';
  clean.push(() => {
    delete process.env['OVH_TEST_ENV'];
  });
  const profile = effectiveConfig([], false).values.profile;
  profile.live.adapters = { 'gpt-live': { secrets: { api_key: 'env:OVH_TEST_ENV' } } };
  expect(await liveSecrets(profile, gpt, options).resolve('api_key')()).toBe('env-sentinel');
  await secretStore('file', options).set('openai', 'file-sentinel');
  profile.secret_store = 'file';
  profile.live.adapters['gpt-live']!.secrets!.api_key = 'secret:openai';
  expect(await liveSecrets(profile, gpt, options).resolve('api_key')()).toBe('file-sentinel');
});
test('deferred sockets cancel before key resolution and hide rejected key errors', async () => {
  const events = {
    open() {},
    message() {},
    closed() {},
    error() {
      errors++;
    },
  };
  let errors = 0;
  const factory = gptSockets(() => Promise.reject(new Error('sentinel')));
  const socket = factory.open(events);
  expect(socket.send('hello')).toBe(false);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(errors).toBe(1);
  let resolve!: (value: string) => void;
  const pending = gptSockets(
    () =>
      new Promise<string>((done) => {
        resolve = done;
      }),
  ).open(events);
  pending.close();
  resolve('sentinel');
  await new Promise((done) => setTimeout(done, 0));
  expect(errors).toBe(1);
});

test('Claude example starts with a voice reference and keeps credentials out of external operations', async () => {
  const options = setup();
  mkdirSync(join(options.home, 'profiles', 'claude'), { recursive: true });
  writeFileSync(
    join(options.home, 'profiles', 'claude', 'profile.toml'),
    readFileSync('examples/claude-external/profile.toml'),
  );
  let reads = 0;
  const calls: unknown[] = [];
  let invoked!: () => void;
  const ready = new Promise<void>((done) => {
    invoked = done;
  });
  const runtime = start(
    { ...options, profile: 'claude' },
    {
      secrets: {
        service: 'ovh-test-claude',
        native: {
          get() {
            reads++;
            return Promise.resolve('voice-sentinel');
          },
          set() {
            return Promise.resolve();
          },
        },
      },
      agents: {
        mcp: {
          invoke(name, input) {
            calls.push({ name, input });
            invoked();
            return Promise.resolve({ state: 'accepted' });
          },
        },
      },
    },
  );
  clean.push(() => runtime.close());
  expect(reads).toBe(0);
  expect(runtime.config.values.profile.live.adapters?.['gpt-live']?.secrets?.api_key).toBe(
    'secret:openai',
  );
  runtime.agents.submit('claude', taskText('Run tests'), 'example');
  await ready;
  expect(JSON.stringify(calls)).toContain('existing-claude-session');
  expect(JSON.stringify(calls)).not.toContain('voice-sentinel');
  expect(reads).toBe(0);
});

import { taskText } from '@ovh/core';
import { AgentProcesses } from '../../packages/server/src/platform/agent-process';
import { parseId } from '@ovh/core/contracts';
test('agent child environment and argv do not inherit provider credentials', async () => {
  process.env['OVH_TEST_PROVIDER_KEY'] = 'child-env-sentinel';
  clean.push(() => {
    delete process.env['OVH_TEST_PROVIDER_KEY'];
  });
  const processes = new AgentProcesses(agentLaunchEnvironment);
  clean.push(() => processes.close());
  let received!: (line: string) => void;
  const line = new Promise<string>((done) => {
    received = done;
  });
  await processes.open(
    {
      agentId: parseId('agt', 'agt_' + '1'.repeat(26)),
      command: process.execPath,
      args: ['-e', 'console.log(JSON.stringify({env:process.env,argv:process.argv}))'],
      cwd: process.cwd(),
      rules: [],
      skills: [],
      mcpServers: [],
    },
    { line: received, lost() {} },
  );
  const result = await line;
  expect(result).not.toContain('child-env-sentinel');
  expect(result).not.toContain('OVH_TEST_PROVIDER_KEY');
});
test('real op subprocess receives stdin template, never argv values or unrelated environment', async () => {
  const options = setup();
  const bin = join(options.home, 'bin');
  mkdirSync(bin);
  const executable = join(bin, 'op');
  writeFileSync(
    executable,
    `#!${process.execPath}\nconst args=process.argv.slice(2);\nif(process.env.OVH_TEST_PROVIDER_KEY)process.exit(3);\nif(args[0]==='read'){console.log('op-sentinel');}\nelse if(args[1]==='get'){console.log(JSON.stringify({fields:[{id:'password',value:'old'}]}));}\nelse {const body=await Bun.stdin.text();if(!body.includes('op-sentinel')||args.join(' ').includes('op-sentinel'))process.exit(4);}\n`,
    { mode: 0o700 },
  );
  const oldPath = process.env['PATH'];
  process.env['PATH'] = bin;
  process.env['OVH_TEST_PROVIDER_KEY'] = 'unrelated-sentinel';
  clean.push(() => {
    if (oldPath === undefined) delete process.env['PATH'];
    else process.env['PATH'] = oldPath;
    delete process.env['OVH_TEST_PROVIDER_KEY'];
  });
  const store = secretStore('op', options);
  expect(await store.get('vault/item/password')).toBe('op-sentinel\n');
  await store.set('vault/item/password', 'op-sentinel');
  writeFileSync(
    executable,
    `#!${process.execPath}\nconsole.error('op-sentinel');process.exit(1);`,
    { mode: 0o700 },
  );
  await rejects(store.get('vault/item/password'), 'op: unavailable');
});

import { main } from '../../apps/cli';
test('in-process secret command completes, validates usage and never prints input', async () => {
  const options = setup();
  writeFileSync(
    join(options.home, 'config.toml'),
    'config_version=1\n[profile]\nsecret_store="file"\n',
  );
  const input = spyOn(Bun.stdin, 'text').mockResolvedValue('direct-cli-sentinel\n');
  const output = spyOn(console, 'log').mockImplementation(() => {});
  try {
    await main(['secrets', 'set', 'openai', '--home', options.home, '--stdin']);
    expect(await secretStore('file', options).get('openai')).toBe('direct-cli-sentinel');
    expect(output.mock.calls).toEqual([['Secret stored.']]);
    expect(() => main(['secrets'])).toThrow('Usage');
    expect(() => main(['secrets', 'get', 'openai'])).toThrow('Usage');
    expect(() => main(['secrets', 'set', '--stdin'])).toThrow('Usage');
    expect(() => main(['secrets', 'set', 'openai', 'sentinel'])).toThrow('only');
    expect(() => main(['secrets', 'set', 'openai', '--home'])).toThrow('Missing');
    expect(main(['secrets', 'set', 'openai', '--home', options.home])).rejects.toThrow('terminal');
  } finally {
    input.mockRestore();
    output.mockRestore();
  }
});

import { profileText } from '@ovh/core';
import { syntheticOffer } from '../fixtures/voice-offer';
test('bootstrap sends the resolved key only in the provider header and sanitizes transport failure', async () => {
  const options = setup();
  const sentinel = 'socket-provider-sentinel-982';
  await secretStore('file', options).set('openai', sentinel);
  writeFileSync(
    join(options.home, 'config.toml'),
    'config_version=1\n[profile]\nsecret_store="file"\nprompt="Be brief"\n[profile.live]\nadapter="gpt-live"\n[profile.live.adapters.gpt-live]\nmodel = "gpt-live-1.1"\nvoice = "nuri"\nresponsesModel = "test"\ntransport = "webrtc"\n[profile.live.adapters.gpt-live.secrets]\napi_key = "secret:openai"\n[profile.dispatcher]\nadapter = "openai"\nmodel = "test"\napi_key = "env:OPENAI_API_KEY"\n',
  );
  const events: unknown[] = [];
  const printed: unknown[] = [];
  const log = spyOn(console, 'error').mockImplementation((...args) => {
    printed.push(args);
  });
  clean.push(() => log.mockRestore());
  const previous = globalThis.WebSocket;
  let connected!: () => void;
  const ready = new Promise<void>((done) => {
    connected = done;
  });
  const sent: string[] = [];
  const sockets: Socket[] = [];
  class Socket {
    static OPEN = 1;
    readyState = 1;
    bufferedAmount = 0;
    onopen?: () => void;
    onerror?: () => void;
    onclose?: (event: { code: number }) => void;
    onmessage?: (message: { data: string }) => void;
    constructor(_url: string, init: { headers: Record<string, string> }) {
      expect(init.headers['Authorization']).toBe(`Bearer ${sentinel}`);
      sockets.push(this);
      queueMicrotask(() => {
        this.onopen?.();
        connected();
      });
    }
    send(data: string) {
      sent.push(data);
    }
    close() {
      this.readyState = 3;
      this.onclose?.({ code: 1000 });
    }
  }
  globalThis.WebSocket = Socket as unknown as typeof WebSocket;
  clean.push(() => {
    globalThis.WebSocket = previous;
  });
  const created: { url: string; body: string; authorization: string | null }[] = [];
  const request = globalThis.fetch;
  const http = spyOn(globalThis, 'fetch').mockImplementation(((input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith('https://api.openai.com/')) return request(input, init);
    created.push({
      url,
      body: typeof init?.body === 'string' ? init.body : '',
      authorization: new Headers(init?.headers).get('authorization'),
    });
    return Promise.resolve(
      Response.json(
        { session: { id: 'fixture-session' }, transport: { type: 'webrtc', sdp: 'answer' } },
        { status: 201 },
      ),
    );
  }) as typeof fetch);
  clean.push(() => http.mockRestore());
  const runtime = start(options);
  clean.push(() => runtime.close());
  runtime.live.subscribe((event) => events.push(event));
  runtime.live.connect({
    providerGen: 1,
    instructions: profileText('Be brief'),
    history: [],
    model: 'gpt-live-1.1',
    voice: 'nuri',
    options: { backendModel: 'test' },
  });
  await runtime.live.negotiate!(syntheticOffer);
  await ready;
  expect(created.map(({ authorization }) => authorization)).toEqual([`Bearer ${sentinel}`]);
  const current = sockets[0]!;
  current.onerror?.();
  expect(JSON.stringify(events)).toContain('provider_observation');
  expect(JSON.stringify(events)).toContain('rtc.disconnected');
  const config = await (await fetch(runtime.url + 'v1/config/effective')).text();
  const session = await (await fetch(runtime.url + 'v1/session')).text();
  for (const text of [
    JSON.stringify(events),
    JSON.stringify(printed),
    JSON.stringify(sent),
    ...created.map(({ url, body }) => url + body),
    config,
    session,
  ])
    expect(text).not.toContain(sentinel);
  current.close();
  runtime.live.close();
  expect(current.readyState).toBe(3);
});
