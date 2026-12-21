import { spyOn } from 'bun:test';
import { join } from 'node:path';
import { statusArgs } from '../fixtures/tool-args';
import { startTestRuntime as start } from '../fixtures/runtime';
import { clock } from '../../packages/server/src/platform/runtime';
import { virtualTime } from '../unit/time';
import { taskServer, type ServerOptions } from './mcp-task-peer';
import { cleanup, outcome, put, workspace } from './mcp-helpers';
import { client, provider } from './live-tool-helper';

/**
 * The whole path of one call: a fake GPT-Live provider, the real server chain, a fake voice MCP
 * server with a task, a retry key and a late result, and a driven clock for store, scheduler and
 * task polling. Names are generic.
 */
export const profile = `[profile.approvals]
mode="auto"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="test"
voice="nuri"
responsesModel="test"
transport="websocket"
[profile.dispatcher]
adapter="openai"
model="test"
api_key="env:OPENAI_API_KEY"
`;

export type Frame = { type?: string; event_id?: string; content?: string };
export type Input = { name: string; text: string };

export async function roundtrip(
  serverOptions: ServerOptions = {},
  config: { profile?: string; connect?: boolean } = {},
) {
  const options = workspace(config.profile ?? profile);
  const time = virtualTime();
  const controlled = spyOn(clock, 'now').mockImplementation(time.clock.now);
  cleanup.push(() => controlled.mockRestore());
  const server = taskServer({ now: time.clock.now, distinctTasks: true, ...serverOptions });
  put(
    join(options.home, 'mcp.toml'),
    `config_version=1\n[servers.sessions]\ntransport="http"\nidempotency_keys={ask_session="request_id"}\nurl="${server.url}mcp"\n`,
  );
  /** The fake provider acknowledges every append at once, like the real one. */
  const behavior = { acknowledge: true };
  const acknowledgements: Record<string, string> = {
    'session.thinking.append': 'session.thinking.appended',
    'session.commentary.append': 'session.commentary.appended',
  };
  const peer = provider((frame, events) => {
    const type = acknowledgements[String(frame['type'])];
    if (type && behavior.acknowledge)
      queueMicrotask(() =>
        events.message(JSON.stringify({ type, client_event_id: frame['event_id'] })),
      );
  });
  const runtime = start(options, {
    liveSockets: peer.factory,
    liveScheduler: time.scheduler,
    remoteTaskTiming: time,
  });
  cleanup.push(() => runtime.close());
  await runtime.mcp.discover('sessions');
  let voice: Awaited<ReturnType<typeof client>> | undefined;
  const connect = async () => (voice = await client(runtime.url, cleanup));
  if (config.connect !== false) await connect();
  const id = runtime.messages.ports.sessionId;
  const frames = () => peer.requests as Frame[];
  const sent = (type: string, text?: string) =>
    frames().filter(
      (frame) => frame.type === type && (text === undefined || frame.content?.includes(text)),
    );
  /** Frames that put a text into the model's context without a spoken turn. */
  const silent = (text: string) => sent('session.thinking.append', text);
  /** The short spoken announcement. It points to the silent result and never repeats its text. */
  const announced = () => sent('session.commentary.append', 'already in your context');
  const settle = async (ms = 0) => {
    time.advance(ms);
    await Bun.sleep(100);
  };
  /** A quiet half second on the driven store clock lets the idle policy hand a message over. */
  const pause = () => settle(1500);
  /** A control message of the browser, stamped with the current generations. */
  const control = (message: Record<string, unknown>) => {
    const { clientGen, providerGen, playbackEpoch } = runtime.store.session(id);
    voice!.ws.send(JSON.stringify({ clientGen, providerGen, playbackEpoch, ...message }));
  };
  /** The caller speaks over the voice: the browser clears its playback. */
  const interrupt = () => {
    const { playbackEpoch } = runtime.store.session(id);
    control({
      type: 'clear',
      playbackEpoch: playbackEpoch + 1,
      rendered: 0,
      discarded: 0,
      reason: 'speech',
      speechEvidence: 'transcript',
    });
  };
  /** The browser's voice detector reports whether the caller is speaking. */
  const activity = (speaking: boolean) =>
    control({ type: 'activity', speaking, probability: Number(speaking), time: Number(!speaking) });
  /** The browser reports whether it is playing the voice. */
  const playing = (value: boolean) => control({ type: 'media_output', playing: value, time: 0 });
  /** The model finishes its reply to the tool output, so only the pause rule can hold a message. */
  const quiet = async (name = 'continued') => {
    peer.event({ type: 'response.created', response: { id: name } });
    peer.event({ type: 'response.completed', response: { id: name } });
    await settle();
  };
  let voiceTurns = 0;
  /** The model speaks one turn and the browser plays it to the end. */
  async function hear() {
    const response = { id: `voice_${++voiceTurns}` };
    peer.event({ type: 'response.created', response });
    peer.receive({ type: 'session.output_audio.delta', delta: btoa('4\x12'.repeat(480)) });
    playing(true);
    await settle(100);
    peer.event({ type: 'response.completed', response });
    playing(false);
    await settle(100);
  }
  /** The model calls ask_session and gets the task receipt. */
  async function ask(callId: string, input: Input = { name: 'research', text: 'Which build?' }) {
    const receipt = peer.result(callId);
    peer.call(callId, 'mcp_call', {
      name: 'sessions__ask_session',
      arguments: JSON.stringify(input),
    });
    const { item } = await receipt;
    const external = (JSON.parse(item.output) as { external: { text: string } }).external;
    const { callId: taskCallId } = outcome(external).result as { callId: string };
    return { receipt: item.output, taskCallId };
  }
  /** The model calls a tool of the voice server and gets its output. */
  async function tool(callId: string, name: string, input: Record<string, unknown>) {
    const output = peer.result(callId);
    peer.call(callId, name, input as never);
    const { external } = JSON.parse((await output).item.output) as { external: { text: string } };
    return outcome(external);
  }
  /** The model asks for the state of a task. */
  async function status(taskCallId: string, callId = `status_${taskCallId}`) {
    const lookup = peer.result(callId);
    peer.call(callId, 'status', statusArgs(taskCallId));
    const { external } = JSON.parse((await lookup).item.output) as { external: { text: string } };
    return outcome(external);
  }
  return {
    options,
    server,
    time,
    peer,
    runtime,
    get voice() {
      return voice!;
    },
    connect,
    id,
    frames,
    sent,
    silent,
    announced,
    settle,
    pause,
    quiet,
    behavior,
    hear,
    control,
    interrupt,
    playing,
    activity,
    ask,
    tool,
    status,
  };
}
export type Roundtrip = Awaited<ReturnType<typeof roundtrip>>;
