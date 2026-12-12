// Test controls live only in this executable, never in the served API.
import { createInterface } from 'node:readline';
import { readdirSync } from 'node:fs';
import { start } from '@ovh/server';
import { FakeLive } from '@ovh/live';
import { argumentsFor } from '../../apps/cli';
import type { LiveEvent, LiveConnect, ExternalEnvelope, ProfileText } from '@ovh/core/contracts';

const options = JSON.parse(process.argv[2]!) as { home: string; cwd: string; port: number };
const send = (value: object) => process.stdout.write(JSON.stringify(value) + '\n');
const listeners = new Set<(event: LiveEvent) => void>();
const injected: (ExternalEnvelope | ProfileText)[] = [];
let startup: LiveConnect | undefined;
// eslint-disable-next-line @typescript-eslint/unbound-method -- Called below with the original receiver.
const subscribe = FakeLive.prototype.subscribe;
FakeLive.prototype.subscribe = function (listener) {
  listeners.add(listener);
  const unsubscribe = subscribe.call(this, listener);
  return () => {
    listeners.delete(listener);
    unsubscribe();
  };
};
// eslint-disable-next-line @typescript-eslint/unbound-method -- Called below with the original receiver.
const connect = FakeLive.prototype.connect;
FakeLive.prototype.connect = function (input) {
  startup = input;
  connect.call(this, input);
};
// eslint-disable-next-line @typescript-eslint/unbound-method -- Called below with the original receiver.
const inject = FakeLive.prototype.inject;
FakeLive.prototype.inject = function (value, mode) {
  injected.push(value);
  inject.call(this, value, mode);
};
// eslint-disable-next-line @typescript-eslint/unbound-method -- Called below with the original receiver.
const result = FakeLive.prototype.submitToolResult;
FakeLive.prototype.submitToolResult = function (id, value, generation) {
  result.call(this, id, value, generation);
  send({ event: 'result:' + id, value: { item: { output: JSON.stringify({ external: value }) } } });
};
// No environment secrets or native agent configuration are inherited.
const emptyXdgConfiguration = ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME'].every(
  (name) => readdirSync(process.env[name]!).length === 0,
);
const runtime = start({ ...argumentsFor(['--profile', 'offline', '--port', '0'], options.cwd) });
if (!(runtime.live instanceof FakeLive)) throw new Error('Offline profile must select fake live');
const live = runtime.live;
const sessionId = runtime.store.events(0)[0]!.sessionId;
function emit(value: object) {
  const event = {
    providerGen: runtime.store.snapshot(sessionId).session.providerGen,
    ...value,
  } as LiveEvent;
  listeners.forEach((listener) => listener(event));
}
function command(op: string, args: Record<string, unknown>) {
  switch (op) {
    case 'call':
      emit({
        type: 'toolRequested',
        callScope: 'fixture',
        callId: String(args.id),
        responseId: 'offline_' + String(args.id),
        name: args.name,
        arguments: JSON.stringify(args.input),
      });
      return null;
    case 'event':
      emit(args);
      return null;
    case 'state':
      return {
        startup,
        injected,
        audio: live.audio.map((packet) => [...packet.samples]),
        history: runtime.store.conversations.history(sessionId),
        snapshot: runtime.store.snapshot(sessionId),
        events: runtime.store.events(0),
        calls: runtime.store.calls(sessionId),
        records: runtime.store.records(sessionId),
        isolation: {
          emptyXdgConfiguration,
          keys: Object.keys(process.env).sort(),
          path: process.env['PATH'],
        },
      };
    case 'flush':
      // A pipe roundtrip lets preceding WebSocket activity reach the listener.
      return new Promise((resolve) => setTimeout(() => resolve(null), 10));
    default:
      throw new Error('Unknown offline control');
  }
}
send({ event: 'ready', value: { url: runtime.url } });
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line) as { id: number; op: string; args: Record<string, unknown> };
  void Promise.resolve()
    .then(() => command(request.op, request.args))
    .then(
      (value) => send({ id: request.id, result: value }),
      (error: unknown) => send({ id: request.id, error: String(error) }),
    );
}
runtime.close();
