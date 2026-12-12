import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { EffectGate, externalEnvelope } from '@ovh/core';
import { Tools, httpTools } from '@ovh/tools';
import type {
  HttpTool,
  ToolBoundary,
  RuntimeConfig,
  SecretStore,
  JsonValue,
} from '@ovh/core/contracts';
import { DeclarativeHttp } from '../packages/server/src/platform/http-runtime';
import type {
  HttpNetworkRequest,
  HttpResponse,
} from '../packages/server/src/platform/http-network';
import { harness } from './unit/helpers';

export const httpDefinition: HttpTool = {
  name: 'rest_test',
  description: 'Read a REST resource',
  method: 'GET',
  url: 'https://api.example.test/items/{id}',
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: { id: { type: 'string' } },
    required: ['id'],
  },
};
export function httpHarness(
  options: {
    declarations?: HttpTool[];
    config?: NonNullable<RuntimeConfig['profile']['tools']>;
    secrets?: SecretStore;
    request?: (input: HttpNetworkRequest) => Promise<HttpResponse>;
    before?: ToolBoundary['before'];
  } = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'ovh-http-'));
  const h = harness();
  const sessionId = h.store.create('/http-test').id;
  const boundary: ToolBoundary = {
    envelope: (input) => externalEnvelope(h.store, sessionId, input),
    next: () => h.ids.next('call'),
    now: () => '2026-12-12T00:00:00.000Z',
    event: (type, data) => h.store.recordEvent(sessionId, type, data),
    before: options.before ?? (() => Promise.resolve({ allowed: true, reason: '' })),
  };
  const tools = new Tools(boundary);
  const runtime = new DeclarativeHttp({
    root,
    config: options.config ?? {},
    secrets: options.secrets ?? {
      get: () => Promise.resolve(undefined),
      set: () => Promise.resolve(),
    },
    ...(options.request ? { request: options.request } : {}),
  });
  httpTools(tools, options.declarations ?? [httpDefinition], runtime);
  const gate = new EffectGate({
    store: h.store,
    sessionId,
    identity: h.ids,
    executor: tools,
    boundary,
  });
  return {
    ...h,
    sessionId,
    tools,
    gate,
    runtime,
    root,
    boundary,
    close() {
      gate.close();
      runtime.close();
      h.store.close();
      rmSync(root, { force: true, recursive: true });
    },
    async run(
      name = 'rest_test',
      input: JsonValue = { id: 'one' },
      id: string = crypto.randomUUID(),
    ) {
      const envelope = await gate.run({
        name,
        input,
        scope: 'http',
        providerCallId: id,
        providerGen: 1,
      });
      return {
        envelope,
        ...(JSON.parse(envelope!.text) as { status: string; result: Record<string, JsonValue> }),
      };
    },
  };
}
