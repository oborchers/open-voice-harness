/**
 * Throwaway test stand for DR-1591: the real app with a synthetic voice provider, a scripted agent,
 * a local text peer and invented content. No credentials, no paid calls.
 * Usage: bun spike/dr-1591/harness.ts <port>   (control server on port + 10)
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentChannelEvents, LiveSocketEvents, LiveSocketFactory } from '@ovh/core/contracts';
import { createToken } from '@ovh/server';
import { startTestRuntime } from '../../tests/fixtures/runtime';
import { grantFixtureMessages } from '../../tests/fixtures/message-access';

type Ports = NonNullable<Parameters<typeof startTestRuntime>[1]>;
const port = Number(process.argv[2] ?? 7991);
const root = mkdtempSync(join(tmpdir(), 'ovh-dr1591-'));
const cwd = join(root, 'demo-app');
const home = join(root, 'home');
mkdirSync(cwd);
mkdirSync(home);
writeFileSync(
  join(home, 'config.toml'),
  `config_version=1
[profile]
prompt="Demo profile"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model = "gpt-live-1.1"
voice = "nuri"
transport = "websocket"
responsesModel = "gpt-6-luna"
[profile.dispatcher]
adapter = "openai"
model = "gpt-6-luna"
api_key = "env:OPENAI_API_KEY"
[profile.summary]
adapter = "none"
[profile.agents.codex]
backend = "acp"
harness = "codex"
command = "scripted-agent"
`,
);

let provider: LiveSocketEvents | undefined;
const emit = (value: object) => provider?.message(JSON.stringify(value));
const liveSockets: LiveSocketFactory = {
  open(events) {
    provider = events;
    queueMicrotask(() => events.open());
    return {
      send(raw) {
        if ((JSON.parse(raw) as { type: string }).type === 'session.start')
          queueMicrotask(() => emit({ type: 'session.started', session: {} }));
        return true;
      },
      close: () => events.closed(),
    };
  },
};

let agent: AgentChannelEvents | undefined;
let promptId: number | undefined;
const update = (value: object) =>
  agent?.line(JSON.stringify({ method: 'session/update', params: { sessionId: 'demo', update: value } }));
const processes: NonNullable<NonNullable<Ports['agents']>['processes']> = {
  open(_launch, channel) {
    return Promise.resolve({
      close: () => {},
      send(line) {
        const { id, method } = JSON.parse(line) as { id?: number; method?: string };
        if (id === undefined || !method) return;
        if (method === 'session/prompt') {
          agent = channel;
          promptId = id;
          queueMicrotask(() => {
            update({ sessionUpdate: 'plan', entries: [
              { content: 'Testlauf starten', status: 'in_progress' },
              { content: 'Ursache des Fehlers finden', status: 'pending' },
              { content: 'Korrigieren und erneut testen', status: 'pending' },
            ] });
            update({ sessionUpdate: 'tool_call', toolCallId: 'read', title: 'Read package.json', kind: 'read', status: 'completed' });
            update({ sessionUpdate: 'tool_call', toolCallId: 'test', title: 'bun test', kind: 'execute', status: 'in_progress' });
          });
          return;
        }
        const result = method === 'initialize' ? { protocolVersion: 1, agentInfo: { version: '2.13.0' } }
          : method === 'session/new' ? { sessionId: 'demo' } : {};
        queueMicrotask(() => channel.line(JSON.stringify({ id, result })));
      },
    });
  },
};

const reply = 'Auf dem Bild ist der Aufbau gut zu erkennen. Ich würde das Regal um zehn Zentimeter nach links rücken, dann bleibt die Steckdose frei.';
const usage = { input_tokens: 820, output_tokens: 64, total_tokens: 884 };
const peer = Bun.serve({
  hostname: '127.0.0.1', port: 0,
  async fetch(request) {
    const body = (await request.json()) as { stream?: boolean };
    const base = { id: 'resp_demo', created_at: 1, model: 'gpt-6-luna' };
    const item = { type: 'message', id: 'msg_demo', role: 'assistant' };
    const output = [{ ...item, content: [{ type: 'output_text', text: reply, annotations: [] }] }];
    if (!body.stream) return Response.json({ ...base, output, usage, status: 'completed' });
    let n = 0;
    const line = (type: string, value: object) => 'data: ' + JSON.stringify({ type, sequence_number: n++, ...value }) + '\n\n';
    return new Response(
      line('response.created', { response: base }) +
        line('response.output_item.added', { output_index: 0, item }) +
        line('response.output_text.delta', { output_index: 0, item_id: item.id, delta: reply }) +
        line('response.output_item.done', { output_index: 0, item }) +
        line('response.completed', { response: { ...base, usage } }),
      { headers: { 'content-type': 'text/event-stream' } },
    );
  },
});

const options = { cwd, home, port };
const runtime = startTestRuntime(options, {
  liveSockets,
  agents: { processes },
  textModelHttp: (_url, init) => fetch(`${peer.url.origin}/v1/responses`, init),
  liveModelGet: () =>
    Promise.resolve({ data: ['gpt-live-1.1', 'gpt-6-luna', 'gpt-6-sol', 'gpt-6-terra'].map((id) => ({ id })) }),
});

const store = runtime.store;
const a = runtime.messages.ports.sessionId;
type Said = ['user' | 'assistant', string];
const fill = (id: typeof a, lines: Said[]) =>
  lines.forEach(([role, text], i) =>
    store.transcript(id, { role, origin: 'voice', hearing: role === 'user' ? 'received' : 'played', responseId: `seed-${i}`, text }),
  );
fill(a, [
  ['user', 'Kannst du mir bitte einmal zusammenfassen, was für den Umzug der Werkstatt nächste Woche noch alles ansteht und wer sich um was kümmert?'],
  ['assistant', 'Gern. Offen sind drei Punkte: der Transporter für Dienstag, die Übergabe der alten Schlüssel und der Stromanschluss für die Drehbank. Den Transporter wollte Jana reservieren.'],
  ['user', 'Und was ist mit dem Elektriker, hat der sich schon gemeldet?'],
  ['assistant', 'Noch nicht. Die Anfrage ging am Montag raus. Ich würde morgen früh nachhaken, weil der Anschluss vor der Drehbank fertig sein muss.\n\n- Dienstag: Transporter und Umzug\n- Mittwoch: Stromanschluss\n- Donnerstag: Probelauf der Drehbank'],
  ['user', 'Gut, dann erinnere mich morgen um neun daran.'],
  ['assistant', 'Mache ich. Morgen um neun erinnere ich dich an den Elektriker.'],
]);
const created = (await (await fetch(new URL('/v1/conversations?reuseEmpty=false', runtime.url), {
  method: 'POST', headers: { 'Idempotency-Key': 'second' } })).json()) as { snapshot: { session: { id: typeof a } } };
const b = created.snapshot.session.id;
fill(b, [
  ['user', 'Welche Tests sind im Demo-Projekt gerade rot?'],
  ['assistant', 'Zwei Tests schlagen fehl, beide im Modul für die Rechnungsnummern. Soll Codex sich das ansehen?'],
]);

const token = createToken(options, 'Werkstattkalender');
grantFixtureMessages(options, token, a);
const notices = [
  'Der Transporter ist für Dienstag, 8 Uhr, bestätigt. Abholung am Hof 3, Führerschein mitbringen.',
  'Die Lieferung der Werkbank verschiebt sich auf Mittwoch zwischen 10 und 12 Uhr.',
  'Der Elektriker fragt, ob ein Drehstromanschluss mit 16 oder 32 Ampere gebraucht wird.',
];
for (const [i, text] of notices.entries())
  await fetch(new URL('/v1/webhooks/notify', runtime.url), {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ event_id: `n${i}`, text }),
  }).then(async (r) => { if (!r.ok) console.error(r.status, await r.text()); });

const actions: Record<string, (body: Record<string, string>) => unknown> = {
  heard: ({ text }) => emit({ type: 'session.input_transcript.delta', delta: text }),
  spoken: ({ text }) => emit({ type: 'session.output_transcript.delta', delta: text }),
  audio: ({ seconds = '3' }) => {
    for (let p = 0; p < Number(seconds) * 24000; p += 2400) {
      const samples = Int16Array.from({ length: 2400 }, (_, i) => Math.sin((p + i) / 18) * 6000);
      emit({ type: 'session.output_audio.delta', delta: Buffer.from(samples.buffer).toString('base64') });
    }
  },
  delegate: ({ prompt }) => {
    const event = (value: object) => emit({ type: 'response.event', delegation_id: 'demo', event: value });
    event({ type: 'response.created', response: { id: 'demo' } });
    event({ type: 'response.output_item.done', response_id: 'demo', item: { type: 'function_call', name: 'agent_submit', call_id: 'submit',
      arguments: JSON.stringify({ agent: 'codex', prompt, idempotency_key: 'demo' }) } });
    event({ type: 'response.completed', response: { id: 'demo' } });
  },
  agentDone: ({ text }) => {
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'test', status: 'completed' });
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
    agent?.line(JSON.stringify({ id: promptId, result: { stopReason: 'end_turn' } }));
  },
  ids: () => ({ a, b }),
};
const control = Bun.serve({
  hostname: '127.0.0.1', port: port + 10,
  async fetch(request) {
    const name = new URL(request.url).pathname.slice(1);
    const body = request.method === 'POST' ? ((await request.json()) as Record<string, string>) : {};
    const action = actions[name];
    if (!action) return new Response('unknown', { status: 404 });
    return Response.json((await action(body)) ?? { ok: true });
  },
});
console.log(JSON.stringify({ url: runtime.url, control: control.url.href, a, b }));
const close = () => {
  runtime.close();
  void control.stop(true);
  void peer.stop(true);
  rmSync(root, { recursive: true, force: true });
  process.exit(0);
};
process.once('SIGINT', close);
process.once('SIGTERM', close);
