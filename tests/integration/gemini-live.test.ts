import { expect, test } from 'bun:test';
import type { ServerWebSocket } from 'bun';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTestRuntime as start } from '../fixtures/runtime';
import { main } from '../../apps/cli';
import { report } from '@ovh/server';
import { conversationId } from '@ovh/core';
import { decodeAudio, encodeAudio } from '@ovh/core/contracts';
import type {
  AudioWelcome,
  ConversationAttachment,
  LiveSocketEvents,
  LiveSettings,
  ModelTurn,
  TypedMessage,
  TypedMessageId,
} from '@ovh/core/contracts';
import { geminiSockets } from '../live/transport';
import { client } from './live-tool-helper';
import { Player } from '../../apps/web';

function nextMessage(ws: WebSocket, match: (value: unknown) => boolean): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.removeEventListener('message', listener);
      reject(new Error('Local Gemini message timeout'));
    }, 2000);
    function listener(event: MessageEvent) {
      const value: unknown = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
      if (!match(value)) return;
      clearTimeout(timer);
      ws.removeEventListener('message', listener);
      resolve(value);
    }
    ws.addEventListener('message', listener);
  });
}
function isType(value: unknown, type: string): boolean {
  return typeof value === 'object' && value !== null && 'type' in value && value.type === type;
}
async function post(url: string, key: string, body: object): Promise<Response> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Idempotency-Key': key },
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(200);
  return response;
}
function terminalMessage(store: ReturnType<typeof start>['store'], id: TypedMessageId) {
  const current = store.typed.get(id);
  if (current && !['queued', 'running'].includes(current.state)) return Promise.resolve(current);
  return new Promise<TypedMessage>((resolve) => {
    const unsubscribe = store.subscribe((event) => {
      if (event.type !== 'conversation.message') return;
      const message = event.data as unknown as TypedMessage;
      if (message.id !== id || ['queued', 'running'].includes(message.state)) return;
      unsubscribe();
      resolve(message);
    });
  });
}

function typedReply(ws: ServerWebSocket<undefined>, sample = '\x01\0'): void {
  ws.send(
    JSON.stringify({
      serverContent: {
        modelTurn: {
          parts: [
            { inlineData: { mimeType: 'audio/pcm;rate=24000', data: btoa(sample.repeat(240)) } },
          ],
        },
      },
    }),
  );
}

test('Gemini example profile connects through local Gemini socket, clears playback and terminates on usage cutoff', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ovh-gemini-'));
  const home = join(root, 'home');
  mkdirSync(home);
  const profile = readFileSync('examples/gemini-live/profile.toml', 'utf8').replace(
    '[profile.live.adapters.gemini-live]',
    '[profile.live.adapters.gemini-live]\nmaxCostUsd = 1',
  );
  writeFileSync(join(home, 'config.toml'), profile);
  const requests: { [key: string]: unknown }[] = [];
  let remote: ServerWebSocket<undefined> | undefined;
  let credential = '',
    path = '',
    reads = 0;
  let audioReceived!: () => void;
  const toolResponse = Promise.withResolvers<unknown>();
  const answerReceived = Promise.withResolvers<void>();
  const received = new Promise<void>((resolve) => {
    audioReceived = resolve;
  });
  const peer = Bun.serve<undefined>({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request, server) {
      credential = request.headers.get('x-goog-api-key') ?? '';
      path = new URL(request.url).pathname;
      return server.upgrade(request) ? undefined : new Response('', { status: 400 });
    },
    websocket: {
      open(ws) {
        remote = ws;
      },
      message(ws, raw) {
        const value = JSON.parse(String(raw)) as { [key: string]: unknown };
        requests.push(value);
        if (value['setup'])
          ws.send(new TextEncoder().encode(JSON.stringify({ setupComplete: {} })));
        const realtime = value['realtimeInput'] as { text?: string; audio?: unknown } | undefined;
        if (realtime?.text) typedReply(ws);
        const content = value['clientContent'] as
          | { turns?: { role?: string; parts?: { text?: string }[] }[]; turnComplete?: boolean }
          | undefined;
        if (
          content?.turns?.some((turn) =>
            turn.parts?.some(
              (part) =>
                part.text?.includes('"assistantReply"') && part.text.includes('Datei gelesen.'),
            ),
          )
        )
          answerReceived.resolve();
        if (content?.turnComplete) typedReply(ws);
        if (realtime?.audio) audioReceived();
        if (value['toolResponse']) toolResponse.resolve(value['toolResponse']);
      },
    },
  });
  const cleanup: (() => void)[] = [];
  const textTurns: ModelTurn[] = [];
  const runtime = start(
    { cwd: root, home, port: 0, hearingCaptureSeconds: 120 },
    {
      textModel: {
        turn(input) {
          textTurns.push(input);
          return Promise.resolve({ text: 'Datei gelesen.', toolCalls: [], finish: 'stop' });
        },
      },
      liveSockets: geminiSockets(() => {
        reads++;
        return Promise.resolve('fixture-gemini-key');
      }, `ws://127.0.0.1:${peer.port}/gemini`),
    },
  );
  try {
    const settings = (await (
      await fetch(new URL('/v1/settings/live', runtime.url))
    ).json()) as LiveSettings;
    expect(settings.selected).toBe('gemini-live');
    expect(
      settings.adapters
        .filter(({ selectable }) => selectable)
        .map(({ descriptor }) => descriptor.id),
    ).toEqual(['fake', 'gemini-live']);
    expect(reads).toBe(0);
    const id = runtime.store.events(0)[0]!.sessionId;
    const conversation = new URL(`/v1/conversations/${conversationId(id)}/`, runtime.url);
    const messages = new URL('messages', conversation).href;
    const offline = (await (
      await post(messages, 'offline', { text: 'Antworte nach dem Auflegen.' })
    ).json()) as TypedMessage;
    expect(await terminalMessage(runtime.store, offline.id)).toMatchObject({
      state: 'completed',
      response: 'Datei gelesen.',
    });
    expect(reads).toBe(0);
    expect(requests).toEqual([]);
    expect(textTurns.splice(0)).toHaveLength(1);
    const connection = await client(runtime.url, cleanup);
    connection.ws.binaryType = 'arraybuffer';
    expect(reads).toBe(1);
    expect(credential).toBe('fixture-gemini-key');
    expect(path).toBe('/gemini');
    expect(
      runtime.store.events(0).find(({ type }) => type === 'provider.opened')?.data,
    ).toMatchObject({
      modalities: { input: ['audio', 'text'], output: ['audio'] },
    });
    expect(requests[0]).toMatchObject({
      setup: {
        generationConfig: { speechConfig: { languageCode: 'de-DE' } },
        tools: [
          {
            functionDeclarations: expect.arrayContaining([
              expect.objectContaining({ name: 'status', behavior: 'NON_BLOCKING' }),
            ]) as unknown,
          },
        ],
      },
    });
    const setup = requests[0]?.['setup'] as { systemInstruction: { parts: { text: string }[] } };
    expect(setup.systemInstruction.parts[0]?.text).toContain('Speak in the language "de-DE".');
    const audioFrame = () => nextMessage(connection.ws, (value) => value instanceof ArrayBuffer);
    const audio = audioFrame();
    const input = { text: 'Hallo per Tastatur' };
    const typed = (await (await post(messages, 'keyboard', input)).json()) as TypedMessage;
    // Observe the server ledger as well as a real socket output.
    const first = decodeAudio(new Uint8Array((await audio) as ArrayBuffer));
    expect(await (await fetch(`${messages}/${typed.id}`)).json()).toMatchObject({
      id: typed.id,
      state: 'delivered',
    });
    expect(requests.at(-1)).toEqual({ realtimeInput: input });
    expect(textTurns).toHaveLength(0);
    expect((await (await post(messages, 'keyboard', input)).json()) as TypedMessage).toMatchObject({
      id: typed.id,
      state: 'delivered',
    });
    expect(runtime.store.conversations.history(id).slice(-1)).toMatchObject([
      { role: 'user', text: input.text, origin: 'typed', typedMessageId: typed.id },
    ]);
    const tail = audioFrame();
    typedReply(remote!, '\0\x20');
    const last = decodeAudio(new Uint8Array((await tail) as ArrayBuffer));
    const playing = runtime.store.snapshot(id).session;
    const player = new Player(24000);
    player.configure(playing.clientGen, playing.providerGen, playing.playbackEpoch);
    expect(player.receive(first, 0)).toBe(true);
    expect(player.receive(last, 10)).toBe(true);
    const ended = nextMessage(connection.ws, (value) => isType(value, 'outputTurn'));
    remote!.send(
      JSON.stringify({
        serverContent: { outputTranscription: { text: 'Hallo zurück.' }, turnComplete: true },
      }),
    );
    expect(await ended).toMatchObject({ startPosition: 0, endPosition: 480, interrupted: false });
    const samples = new Float32Array(480);
    player.render([samples], 2880);
    expect(samples.subarray(0, 240)).toEqual(new Float32Array(240).fill(1 / 32768));
    expect(samples.subarray(240)).toEqual(new Float32Array(240).fill(0.25));
    expect(player.progress()).toMatchObject({
      received: 480,
      rendered: 480,
      discarded: 0,
      missing: 0,
      samplePosition: 480,
    });
    const receipt = new Promise<void>((resolve) => {
      const stop = runtime.store.subscribe((event) => {
        if (event.type === 'playback.receipt') {
          stop();
          resolve();
        }
      });
    });
    connection.ws.send(
      JSON.stringify({
        type: 'hearing_pcm',
        clientGen: playing.clientGen,
        providerGen: playing.providerGen,
        playbackEpoch: playing.playbackEpoch,
        frame: 2880,
        rate: 24000,
        timeMs: Date.now(),
        sourceSegment: last.header.segment,
        sourcePosition: player.progress().samplePosition,
        pcm: btoa('\0\x20'.repeat(240)),
      }),
    );
    connection.ws.send(
      JSON.stringify({
        type: 'receipt',
        progress: player.progress(),
      }),
    );
    await receipt;
    expect(
      runtime.store.conversations.history(id).filter((entry) => entry.responseId === 'gemini_1_0'),
    ).toMatchObject([{ text: 'Hallo zurück.', hearing: 'played' }]);
    remote!.send(
      JSON.stringify({
        toolCall: { functionCalls: [{ id: 'list-typed', name: 'agent_list', args: {} }] },
      }),
    );
    expect(await toolResponse.promise).toMatchObject({
      functionResponses: [{ id: 'list-typed', name: 'agent_list' }],
    });
    expect(runtime.store.calls(id)).toHaveLength(1);
    const change = nextMessage(
      connection.ws,
      (value) =>
        isType(value, 'connection') &&
        (value as { reason: string }).reason === 'provider_generation',
    );
    remote!.send(JSON.stringify({ serverContent: { interrupted: true } }));
    const generation = (await change) as AudioWelcome;
    const session = runtime.store.events(0)[0]!.sessionId;
    const state = runtime.store.snapshot(session).session;
    expect(generation.playbackEpoch).toBe(state.playbackEpoch);
    connection.ws.send(
      encodeAudio({
        header: {
          version: 1,
          clientGen: state.clientGen,
          providerGen: state.providerGen,
          playbackEpoch: state.playbackEpoch,
          segment: 0,
          position: 0,
          sampleRate: 24000,
          samples: 480,
        },
        samples: new Int16Array(480),
      }),
    );
    await received;
    const realInput = requests.at(-1) as {
      realtimeInput: { audio: { data: string; mimeType: string } };
    };
    expect(realInput.realtimeInput.audio.mimeType).toBe('audio/pcm;rate=16000');
    expect(atob(realInput.realtimeInput.audio.data)).toHaveLength(640);
    const transcript = nextMessage(connection.ws, (value) => isType(value, 'transcript'));
    remote!.send(
      JSON.stringify({ serverContent: { inputTranscription: { text: 'Hallo Hörtest' } } }),
    );
    expect(await transcript).toMatchObject({ role: 'user', text: 'Hallo Hörtest' });
    remote!.send(
      JSON.stringify({ serverContent: { turnComplete: true, interactionStatus: 'IN_PROGRESS' } }),
    );
    const playingBeforeFile = nextMessage(connection.ws, (value) => isType(value, 'outputStarted'));
    typedReply(remote!);
    await playingBeforeFile;
    const upload = { name: 'photo.png', mediaType: 'image/png', data: btoa('image') };
    const attachment = (await (
      await post(new URL('attachments', conversation).href, 'upload', upload)
    ).json()) as ConversationAttachment;
    const withFile = (await (
      await post(messages, 'image', { text: 'Was ist auf dem Bild?', attachments: [attachment.id] })
    ).json()) as TypedMessage;
    expect(await (await fetch(`${messages}/${withFile.id}`)).json()).toMatchObject({
      state: 'completed',
      response: 'Datei gelesen.',
    });
    expect(textTurns.map((turn) => turn.attachments)).toMatchObject([
      [{ attachment: { id: attachment.id, kind: 'image' }, data: upload.data }],
    ]);
    expect(requests.filter((r) => (r['realtimeInput'] as { text?: string })?.text)).toEqual([
      { realtimeInput: input },
    ]);
    const restoration = requests.filter((r) => r['clientContent']);
    expect(restoration).toHaveLength(1);
    expect(restoration[0]).toMatchObject({ clientContent: { turnComplete: false } });
    const sent = nextMessage(connection.ws, (value) => isType(value, 'injectSent'));
    remote!.send(
      JSON.stringify({ serverContent: { turnComplete: true, interactionStatus: 'IDLE' } }),
    );
    expect(await sent).toMatchObject({ mode: 'spoken', ids: [`${withFile.id}_answer`] });
    // injectSent observes our socket write, not receipt on the independent provider socket.
    await answerReceived.promise;
    const batches = requests.slice(requests.indexOf(restoration[0]!) + 1).flatMap((r) =>
      r['clientContent']
        ? [
            r['clientContent'] as {
              turns: { role: string; parts: { text: string }[] }[];
              turnComplete: boolean;
            },
          ]
        : [],
    );
    expect(batches).toHaveLength(1);
    expect(batches[0]?.turnComplete).toBe(true);
    expect(batches[0]!.turns.map(({ role }) => role)).toEqual(['user']);
    expect(JSON.parse(batches[0]!.turns[0]!.parts[1]!.text)).toMatchObject({
      assistantReply: { role: 'assistant', text: 'Datei gelesen.' },
    });
    expect(JSON.stringify(batches)).not.toContain('responsePending');
    expect(JSON.stringify(batches)).not.toContain('notify');
    remote!.send(JSON.stringify({ usageMetadata: { responseTokenCount: 100000 } }));
    await connection.closed;
    expect(runtime.store.events(0).some((e) => e.type === 'live.sessionLimit')).toBe(true);
    expect(runtime.store.events(0).some((e) => e.type === 'live.outputInterrupted')).toBe(true);
    const directory = join(root, 'export');
    const capturedPcm = btoa('\0\x20'.repeat(240));
    for (const artifact of [
      runtime.store.events(0),
      runtime.store.snapshot(id),
      report({ cwd: root, home }, id),
    ]) {
      const serialized = JSON.stringify(artifact);
      expect(serialized).not.toContain(capturedPcm);
      expect(serialized).not.toContain('hearing_pcm');
    }
    const exported = Bun.spawnSync([
      process.execPath,
      'apps/cli/index.ts',
      'report',
      id,
      '--home',
      home,
      '--export-audio',
      directory,
      '--json',
    ]);
    // This test also exercises the CLI's in-process path for coverage.
    const direct = join(root, 'second-export');
    expect(readFileSync(join(directory, 'report.json'), 'utf8')).toContain(id);
    expect(exported.stderr.toString()).toBe('');
    expect(() => main(['report', id, '--home', home, '--export-audio', direct])).toThrow(
      'No hearing-test audio',
    );
    expect(readFileSync(join(directory, 'relay-24000.s16le')).subarray(0, 480)).toEqual(
      Buffer.from('\x01\0'.repeat(240), 'latin1'),
    );
    expect(readFileSync(join(directory, 'worklet-24000.s16le'))).toEqual(
      Buffer.from('\0\x20'.repeat(240), 'latin1'),
    );
    expect(
      readFileSync(join(directory, 'audio.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((row) => JSON.parse(row) as { source: string })
        .find((row) => row.source === 'worklet'),
    ).toMatchObject({ turnId: 0, responseId: 'gemini_1_0', sourcePosition: 480 });
    expect(requests.filter((r) => r['setup'])).toHaveLength(1);
  } finally {
    cleanup.forEach((close) => close());
    runtime.close();
    await peer.stop(true);
    rmSync(root, { recursive: true, force: true });
  }
});

test('typed Gemini input queues through slow startup and reconnect, and is interrupted on explicit hangup', async () => {
  const { virtualTime } = await import('../unit/time');
  const time = virtualTime();
  const root = mkdtempSync(join(tmpdir(), 'ovh-gemini-typed-ready-'));
  const profile = readFileSync('examples/gemini-live/profile.toml', 'utf8').replace(
    'language = "de-DE"\n',
    '',
  );
  writeFileSync(join(root, 'config.toml'), profile);
  const requests: { [key: string]: unknown }[] = [];
  let onSetup: (events: LiveSocketEvents) => void = () => {};
  const observeSetup = () => new Promise<LiveSocketEvents>((resolve) => (onSetup = resolve));
  const runtime = start(
    { cwd: root, home: root, port: 0 },
    {
      liveScheduler: time.scheduler,
      liveSockets: {
        open(events) {
          queueMicrotask(() => events.open());
          return {
            send(raw) {
              const value = JSON.parse(raw) as { [key: string]: unknown };
              requests.push(value);
              if (value['setup']) onSetup(events);
              return true;
            },
            close() {},
          };
        },
      },
    },
  );
  const cleanup: (() => void)[] = [];
  try {
    const session = runtime.store.events(0)[0]!.sessionId;
    const messages = new URL(`/v1/conversations/${conversationId(session)}/messages`, runtime.url);
    const outside = (await (
      await post(messages.href, 'without-model', { text: 'Text ohne Anruf' })
    ).json()) as TypedMessage;
    const missing = await terminalMessage(runtime.store, outside.id);
    expect(missing.state).toBe('failed');
    expect(missing.error).toContain('Configure a text model');
    expect(
      await (await fetch(new URL('/v1/settings/live?catalog=false', runtime.url))).json(),
    ).toMatchObject({ typedInput: { direct: true, problem: missing.error } });
    const first = observeSetup();
    const call = client(runtime.url, cleanup);
    const socket = await first;
    expect(requests[0]).not.toHaveProperty('setup.generationConfig.speechConfig.languageCode');
    const input = { text: 'Sende nach Verbindungsaufbau' };
    const waiting = (await (await post(messages.href, 'wait', input)).json()) as TypedMessage;
    expect(runtime.store.typed.get(waiting.id)?.state).toBe('queued');
    time.advance(15000);
    expect(runtime.store.typed.get(waiting.id)?.state).toBe('queued');
    expect(requests.filter((value) => value['realtimeInput'])).toEqual([]);
    const delivered = terminalMessage(runtime.store, waiting.id);
    socket.message('{"setupComplete":{}}');
    const { ws } = await call;
    expect((await delivered).state).toBe('delivered');
    expect(requests.at(-1)).toEqual({ realtimeInput: input });
    const requestCount = requests.length;
    expect(
      await (await fetch(new URL('/v1/settings/live?catalog=false', runtime.url))).json(),
    ).toMatchObject({
      callReasoning: { model: 'gemini-live-1', usesVoiceModel: true },
    });
    expect(requests).toHaveLength(requestCount);
    const upload = new URL('attachments', new URL('./', messages));
    const image = (await (
      await post(upload.href, 'image', { name: 'photo.png', mediaType: 'image/png', data: 'YWJj' })
    ).json()) as ConversationAttachment;
    const withImage = (await (
      await post(messages.href, 'without-image-model', { text: '', attachments: [image.id] })
    ).json()) as TypedMessage;
    const imageFailure = await terminalMessage(runtime.store, withImage.id);
    expect(imageFailure.state).toBe('failed');
    expect(imageFailure.error).toContain('Configure a text model');

    const renewed = observeSetup();
    socket.message(
      JSON.stringify({
        serverContent: { turnComplete: true, interactionStatus: 'IDLE' },
        sessionResumptionUpdate: { resumable: true, newHandle: 'typed-resume' },
        goAway: { timeLeft: '10s' },
      }),
    );
    const resumedSocket = await renewed;
    expect(requests.at(-1)).toMatchObject({
      setup: { sessionResumption: { handle: 'typed-resume' } },
    });
    const duringRenewal = { text: 'Sende nach Wiederaufnahme' };
    const waitingForRenewal = (await (
      await post(messages.href, 'renewal', duringRenewal)
    ).json()) as TypedMessage;
    expect(runtime.store.typed.get(waitingForRenewal.id)?.state).toBe('queued');
    const deliveredAfterRenewal = terminalMessage(runtime.store, waitingForRenewal.id);
    resumedSocket.message('{"setupComplete":{}}');
    expect((await deliveredAfterRenewal).state).toBe('delivered');
    expect(requests.at(-1)).toEqual({ realtimeInput: duringRenewal });

    const replacement = observeSetup();
    resumedSocket.closed();
    time.advance(1000);
    const second = await replacement;
    const retry = { text: 'Neu verbinden' };
    const queued = (await (await post(messages.href, 'reconnect', retry)).json()) as TypedMessage;
    time.advance(15000);
    expect(runtime.store.typed.get(queued.id)?.state).toBe('queued');
    const retried = terminalMessage(runtime.store, queued.id);
    second.message('{"setupComplete":{}}');
    expect((await retried).state).toBe('delivered');

    const third = observeSetup();
    second.closed();
    time.advance(1000);
    await third;
    const canceled = (await (
      await post(messages.href, 'cancel', { text: 'Einzeln abbrechen' })
    ).json()) as TypedMessage;
    const interrupted = await post(`${messages.href}/${canceled.id}/cancel`, 'interrupt', {});
    expect(await interrupted.json()).toMatchObject({ state: 'interrupted' });
    const stillWaiting = (await (
      await post(messages.href, 'hangup', { text: 'Nie zugestellt' })
    ).json()) as TypedMessage;
    const ended = terminalMessage(runtime.store, stillWaiting.id);
    ws.send(JSON.stringify({ type: 'finish' }));
    expect(await ended).toMatchObject({
      state: 'interrupted',
      error: 'The voice connection ended before this message could be delivered.',
    });
    expect(requests.filter((value) => value['realtimeInput'])).toEqual([
      { realtimeInput: input },
      { realtimeInput: duringRenewal },
      { realtimeInput: retry },
    ]);
  } finally {
    cleanup.forEach((close) => close());
    runtime.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 10000);

for (const limit of ['time_limit', 'cost_limit'] as const) {
  test(`Gemini limits after a provider switch and a new conversation: ${limit}`, async () => {
    const { virtualTime } = await import('../unit/time');
    const time = virtualTime();
    const root = mkdtempSync(join(tmpdir(), 'ovh-gemini-budget-'));
    writeFileSync(
      join(root, 'config.toml'),
      readFileSync('examples/gemini-live/profile.toml', 'utf8')
        .replace(
          '[profile.live.adapters.gemini-live]',
          '[profile.live.adapters.gemini-live]\nmaxSessionSeconds = 600\nmaxCostUsd = 1',
        )
        .replace('[profile.idle]', '[profile.idle]\nsafetyCloseAfterSeconds = 900'),
    );
    const connections: {
      events: import('@ovh/core/contracts').LiveSocketEvents;
      closes: number;
    }[] = [];
    const runtime = start(
      { cwd: root, home: root, port: 0 },
      {
        liveScheduler: time.scheduler,
        liveSockets: {
          open(events) {
            const connection = { events, closes: 0 };
            connections.push(connection);
            queueMicrotask(() => events.open());
            return {
              send(data) {
                if ((JSON.parse(data) as { setup?: unknown }).setup)
                  queueMicrotask(() => events.message('{"setupComplete":{}}'));
                return true;
              },
              close() {
                connection.closes++;
              },
            };
          },
        },
      },
    );
    const cleanup: (() => void)[] = [];
    const settings = async (value: object) => {
      const response = await fetch(new URL('/v1/settings/live', runtime.url), {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Origin: new URL(runtime.url).origin,
          'Idempotency-Key': 'gemini-new',
        },
        body: JSON.stringify(value),
      });
      expect(response.status).toBe(200);
    };
    try {
      const first = await client(runtime.url, cleanup);
      connections[0]!.events.message(
        JSON.stringify({ usageMetadata: { promptTokenCount: 100000 } }),
      );
      time.advance(300000);
      first.ws.send(JSON.stringify({ type: 'finish' }));
      await first.closed;
      // A settings change forces replaceableLive.refresh() to construct another adapter.
      await settings({ adapter: 'fake' });
      const offline = await client(runtime.url, cleanup);
      offline.ws.send(JSON.stringify({ type: 'finish' }));
      await offline.closed;
      await settings({ adapter: 'gemini-live' });
      const response = await fetch(new URL('/v1/conversations', runtime.url), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: new URL(runtime.url).origin,
          'Idempotency-Key': 'gemini-new',
        },
        body: '{}',
      });
      expect(response.status).toBe(200);
      const next = await client(runtime.url, cleanup);
      if (limit === 'time_limit') time.advance(600000);
      else
        connections
          .at(-1)!
          .events.message(JSON.stringify({ usageMetadata: { responseTokenCount: 60000 } }));
      await next.closed;
      expect(connections).toHaveLength(2);
      expect(
        runtime.store
          .events(0)
          .some(
            (event) =>
              event.type === 'live.sessionLimit' &&
              (event.data as { reason: string }).reason === limit,
          ),
      ).toBe(true);
      if (limit === 'cost_limit') {
        const events = runtime.store.events(0).filter((event) => event.type === 'live.usage');
        expect(events.at(-1)!.data).toMatchObject({
          outputTokens: 60000,
          pricingGap: 'token_pricing_incomplete',
        });
        expect(events.at(-1)!.data).not.toHaveProperty('estimatedUsd');
        expect(events.at(-1)!.data).not.toHaveProperty('limitEstimateUsd');
      }
    } finally {
      cleanup.forEach((close) => close());
      runtime.close();
      rmSync(root, { force: true, recursive: true });
    }
  });
}

test.each([false, true])(
  'Gemini transport resumption requires recent speech: %s',
  async (active) => {
    const root = mkdtempSync(join(tmpdir(), 'ovh-gemini-recovery-'));
    writeFileSync(join(root, 'config.toml'), readFileSync('examples/gemini-live/profile.toml'));
    const connections: LiveSocketEvents[] = [];
    const runtime = start(
      { cwd: root, home: root, port: 0 },
      {
        liveSockets: {
          open(events) {
            connections.push(events);
            queueMicrotask(() => events.open());
            return {
              send(data) {
                if ((JSON.parse(data) as { setup?: unknown }).setup)
                  queueMicrotask(() => events.message('{"setupComplete":{}}'));
                return true;
              },
              close() {},
            };
          },
        },
      },
    );
    const cleanup: (() => void)[] = [];
    try {
      const { ws, closed } = await client(runtime.url, cleanup);
      const first = connections[0]!;
      if (active)
        first.message(
          JSON.stringify({
            serverContent: { inputTranscription: { text: 'Recent speech' }, turnComplete: true },
          }),
        );
      first.message(
        JSON.stringify({
          sessionResumptionUpdate: { resumable: true, newHandle: 'test-resume-handle' },
        }),
      );
      const end = nextMessage(
        ws,
        (event) =>
          isType(event, 'connection') && (event as { reason?: string }).reason === 'provider_ended',
      );
      const renewed = nextMessage(
        ws,
        (event) =>
          isType(event, 'transportRenewed') && (event as { phase?: string }).phase === 'completed',
      );
      first.closed(1006);
      await Promise.race([end, renewed]);
      // The non-selected observation still has a deadline and a handled rejection.
      expect(connections).toHaveLength(active ? 2 : 1);
      if (!active) await closed;
    } finally {
      cleanup.forEach((close) => close());
      runtime.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
