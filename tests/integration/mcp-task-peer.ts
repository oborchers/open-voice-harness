import { expect } from 'bun:test';
import type { JsonValue } from '@ovh/core/contracts';
import fixture from '../fixtures/mcp-tasks.json';
import { cleanup } from './mcp-helpers';

export const answer = 'Use the debug build.';
export const acknowledgement = 'Question sent.';
export const taskId = 'research-question';
const time = new Date().toISOString();
const base = { taskId, createdAt: time, lastUpdatedAt: time };

type State =
  | 'working'
  | 'completed'
  | 'cancelled'
  | 'expired'
  | 'failed'
  | 'input_required'
  | 'lost'
  | 'invalid'
  | 'needs auth';
export interface ServerOptions {
  toolName?: string;
  keyArgument?: string;
  now?: () => string;
  taskId?: string;
  answer?: string;
  content?: JsonValue[];
  omitStructured?: boolean;
  ttlMs?: number;
  refuseCancel?: boolean;
  inputPollIntervalMs?: number;
  /** Give every tools/call its own task ID, suffixed with the call count. */
  distinctTasks?: boolean;
  /** With distinctTasks, the answer of call N (1-based) when it completes. Defaults to `answer`. */
  answers?: string[];
  immediate?: boolean;
  /** The `_meta` key that carries the acknowledgement. Defaults to `announcement`. */
  acknowledgementKey?: string;
  expectClientTasks?: boolean;
  syncTool?: () => { name: string; text: string } | undefined;
}

export function taskServer(options: ServerOptions = {}) {
  const taskId = options.taskId ?? base.taskId;
  const createdAt = options.now?.() ?? base.createdAt;
  const defaultAnswer = options.answer ?? answer;
  let state: State = 'working';
  const taskStates = new Map<number, State>();
  let loseReceipt = false;
  let loseEveryReceipt = false;
  const blocked = Promise.withResolvers<void>();
  const called = Promise.withResolvers<void>();
  let holdReceipt = false;
  let rejectRepeat = false;
  const calls: unknown[] = [];
  const proofs: unknown[] = [];
  const metas: { method: string; taskId?: string; meta: Record<string, unknown> }[] = [];
  const requests: { method: string; at: number; state?: State }[] = [];
  const serve = (port: number) => Bun.serve({ hostname: '127.0.0.1', port, fetch: handle });
  async function handle(request: Request): Promise<Response> {
    const { id, method, params } = (await request.json()) as {
      id: number;
      method: string;
      params: {
        name?: string;
        arguments?: unknown;
        taskId?: string;
        _meta: Record<string, unknown>;
      };
    };
    if (id === undefined) return new Response(null, { status: 202 });
    const success = (result: unknown) => Response.json({ jsonrpc: '2.0', id, result });
    const error = (code: number, message: string) =>
      Response.json({ jsonrpc: '2.0', id, error: { code, message } });
    const syncTool = options.syncTool?.();
    requests.push({
      method,
      at: options.now ? Date.parse(options.now()) : Date.now(),
      ...(method === 'tasks/get' && { state }),
    });
    if (['tools/call', 'tasks/get', 'tasks/cancel'].includes(method))
      metas.push({
        method,
        ...(params.taskId ? { taskId: params.taskId } : {}),
        meta: params._meta,
      });
    expect(request.headers.get('mcp-protocol-version')).toBe(fixture.protocolVersion);
    expect(request.headers.get('mcp-method')).toBe(method);
    expect(params._meta['io.modelcontextprotocol/protocolVersion']).toBe(fixture.protocolVersion);
    if (method === 'server/discover')
      return success({
        resultType: 'complete',
        supportedVersions: [fixture.protocolVersion],
        capabilities: { tools: {}, ...fixture.clientCapabilities },
      });
    if (method === 'tools/list')
      return success({
        resultType: 'complete',
        tools: [
          {
            name: options.toolName ?? 'ask_session',
            description: 'Ask a session',
            inputSchema: {
              type: 'object',
              additionalProperties: false,
              required: ['name', 'text'],
              properties: {
                name: { type: 'string' },
                text: { type: 'string' },
                [options.keyArgument ?? 'request_id']: { type: 'string' },
              },
            },
          },
          ...(syncTool
            ? [
                {
                  name: syncTool.name,
                  inputSchema: {
                    type: 'object',
                    additionalProperties: false,
                    properties: {},
                    required: [],
                  },
                },
              ]
            : []),
        ],
      });
    expect(params._meta['io.modelcontextprotocol/clientCapabilities']).toEqual(
      options.expectClientTasks === false ? {} : fixture.clientCapabilities,
    );
    const routed = params.name ?? params.taskId!;
    expect(request.headers.get('mcp-name')).toBe(
      routed === 'résultat' ? '=?base64?csOpc3VsdGF0?=' : routed,
    );
    if (method === 'tools/call') {
      calls.push(params.arguments);
      proofs.push(params._meta['ovh/userTranscript']);
      if (syncTool && params.name === syncTool.name)
        return success({
          resultType: 'complete',
          content: [{ type: 'text', text: syncTool.text }],
        });
      called.resolve();
      if (holdReceipt) await blocked.promise;
      if (options.immediate)
        return success({ resultType: 'complete', content: [{ type: 'text', text: answer }] });
      if (loseEveryReceipt || (loseReceipt && calls.length === 1))
        return new Response(null, { status: 503 });
      if (rejectRepeat && calls.length > 1) return error(-32602, 'Key unavailable');
      if (state === 'invalid') return success({ resultType: 'task', taskId });
      return success({
        ...base,
        ...fixture.create,
        taskId: options.distinctTasks ? `${taskId}-${calls.length}` : taskId,
        createdAt,
        lastUpdatedAt: createdAt,
        ttlMs: options.ttlMs ?? null,
        pollIntervalMs: 120,
        _meta: { [options.acknowledgementKey ?? 'announcement']: acknowledgement },
      });
    }
    if (method === 'tasks/cancel') {
      if (options.refuseCancel) return error(-32602, 'Already completing');
      const cancelled = Number(/-(\d+)$/.exec(params.taskId ?? '')?.[1]);
      if (options.distinctTasks && cancelled) taskStates.set(cancelled, 'cancelled');
      else {
        state = 'cancelled';
        taskStates.clear();
      }
      return success(fixture.cancelAcknowledgement);
    }
    const callNumber = Number(/-(\d+)$/.exec(params.taskId ?? '')?.[1]);
    const current = taskStates.get(callNumber) ?? state;
    const answerText = options.answers?.[callNumber - 1] ?? defaultAnswer;
    if (current === 'expired') return error(-32602, 'Task not found');
    if (current === 'lost') return new Response(null, { status: 503 });
    if (current === 'needs auth') return new Response(null, { status: 401 });
    if (current === 'invalid') return success({ resultType: 'complete', taskId: 'wrong' });
    const task = {
      ...fixture.poll,
      taskId: params.taskId ?? taskId,
      createdAt,
      lastUpdatedAt: options.now?.() ?? createdAt,
      ttlMs: options.ttlMs ?? null,
      status: current,
    };
    if (current === 'failed')
      return success({
        ...task,
        error: { code: -32000, message: 'The other session is offline.' },
      });
    if (current === 'input_required')
      return success({
        ...task,
        inputRequests: {},
        pollIntervalMs: options.inputPollIntervalMs ?? 180,
      });
    if (current === 'completed')
      return success({
        ...task,
        result: {
          resultType: 'complete',
          content: options.content ?? [{ type: 'text', text: answerText }],
          ...(!options.omitStructured && {
            structuredContent: {
              id: taskId,
              name: 'research',
              answer: answerText,
              announcement: acknowledgement,
              done: true,
            },
          }),
        },
      });
    if (current === 'cancelled')
      return success({ ...task, statusMessage: 'The other session stopped the task.' });
    return success({ ...task, pollIntervalMs: 180 });
  }
  let listener = serve(0);
  const { url } = listener;
  cleanup.push(() => {
    blocked.resolve();
    void listener.stop(true);
  });
  return {
    url,
    /** The server goes away and later returns on the same port. */
    stop: () => listener.stop(true),
    start: () => {
      listener = serve(Number(url.port));
    },
    calls,
    proofs,
    metas,
    requests,
    /** Distinct retry keys: a repeated request with its original key is no second effect. */
    effects: () => new Set(calls.map((args) => (args as { request_id?: string }).request_id)).size,
    hold() {
      holdReceipt = true;
      return { called: called.promise, release: blocked.resolve };
    },
    /** Sets the state of every task, or with `call` (1-based, needs distinctTasks) of one task. */
    set: (value: State, call?: number) => {
      if (call === undefined) {
        state = value;
        taskStates.clear();
      } else taskStates.set(call, value);
    },
    loseReceipt: (reject = false) => {
      loseReceipt = true;
      rejectRepeat = reject;
    },
    loseEveryReceipt: () => {
      loseEveryReceipt = true;
    },
  };
}
