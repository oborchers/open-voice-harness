import { expect } from 'bun:test';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Snapshot, TypedMessage } from '@ovh/core/contracts';

export type ExportBody = {
  resourceSpans: {
    scopeSpans: {
      spans: {
        name: string;
        traceId: string;
        spanId: string;
        startTimeUnixNano: string;
        endTimeUnixNano: string;
        attributes: {
          key: string;
          value: { stringValue?: string; boolValue?: boolean; doubleValue?: number };
        }[];
      }[];
    }[];
  }[];
};
export const spansOf = (bodies: ExportBody[]) =>
  bodies.flatMap((body) =>
    body.resourceSpans.flatMap((resource) => resource.scopeSpans.flatMap((scope) => scope.spans)),
  );

export function syntheticModel(count = 1) {
  let requests = 0;
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      requests++;
      const body = (await request.json()) as { messages: { role: string }[] };
      const finished = body.messages.some((message) => message.role === 'tool');
      return Response.json({
        id: 'synthetic',
        created: 1,
        model: 'synthetic',
        object: 'chat.completion',
        choices: [
          {
            index: 0,
            finish_reason: finished ? 'stop' : 'tool_calls',
            message: finished
              ? { role: 'assistant', content: 'Synthetic answer' }
              : {
                  role: 'assistant',
                  content: null,
                  tool_calls: Array.from({ length: count }, (_, index) => ({
                    id: `synthetic_${index}`,
                    type: 'function',
                    function: {
                      name: 'read',
                      arguments: JSON.stringify({
                        path: 'missing-canary-file',
                        offset: 0,
                        limit: 1024,
                      }),
                    },
                  })),
                },
          },
        ],
        usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
      });
    },
  });
  return {
    url: server.url.origin + '/v1',
    requests: () => requests,
    close: () => server.stop(true),
  };
}

export function syntheticConfig(
  root: string,
  model: string,
  collector: string,
  enabled: boolean | undefined,
) {
  const home = join(root, 'home');
  mkdirSync(home, { recursive: true });
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[server]
port=0
${enabled === undefined ? '' : `[server.telemetry]\nenabled=${enabled}\nendpoint="${collector}"\n[server.telemetry.authorization]\nstore="env"\nname="OVH_TEST_TELEMETRY_AUTH"`}
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
responsesModel="gpt-6-luna"
[profile.live.adapters.gpt-live.secrets]
api_key="env:OVH_TEST_LIVE_KEY"
[profile.agents.worker]
backend="builtin"
minimum_effect_guarantee="gated"
[profile.agents.worker.model]
adapter="openai-compatible"
model="synthetic"
base_url="${model}"
stream=false
[profile.agent_jobs]
agents=["worker"]
[profile.approvals]
mode="auto"
`,
  );
  return home;
}

export async function until<T>(
  read: () => Promise<T> | T,
  ready: (value: T) => boolean,
  timeout = 5000,
): Promise<T> {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await read();
    if (ready(value)) return value;
    if (Date.now() > end) throw new Error('Synthetic telemetry fixture timed out');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

export async function typedRequest(url: string) {
  const snapshot = (await (await fetch(new URL('/v1/session', url))).json()) as Snapshot;
  expect(snapshot.session.state).not.toBe('live');
  const base = `/v1/conversations/${snapshot.session.conversationId}`;
  const response = await fetch(new URL(`${base}/messages`, url), {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': 'synthetic-typed' },
    body: JSON.stringify({ text: 'Synthetic request canary-prompt' }),
  });
  if (!response.ok)
    throw new Error(`Synthetic typed request failed: ${response.status} ${await response.text()}`);
  expect(response.status).toBe(200);
  const submitted = (await response.json()) as TypedMessage;
  const completed = await until(
    async () =>
      (await (
        await fetch(new URL(`${base}/messages/${submitted.id}`, url))
      ).json()) as TypedMessage,
    (value) => !['queued', 'running'].includes(value.state),
  );
  expect(completed.state).toBe('completed');
  expect(completed.response).toBe('Synthetic answer');
  return snapshot.session.id;
}

/** A built-in agent task, which the program runs without any voice provider. */
export async function agentRequest(url: string, token: string) {
  const post = async <T>(path: string, body: object) => {
    const response = await fetch(new URL(path, url), {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok)
      throw new Error(
        `Synthetic agent request failed: ${response.status} ${await response.text()}`,
      );
    return (await response.json()) as T;
  };
  const { taskId } = await post<{ taskId: string }>('/v1/agents/submit', {
    agent: 'worker',
    prompt: 'Synthetic request canary-prompt',
    idempotency_key: 'synthetic-job',
  });
  await until(
    () => post<{ tasks: { state: string }[] }>('/v1/agents/status', { task_id: taskId }),
    (value) => JSON.stringify(value).includes('"completed"'),
  );
}
