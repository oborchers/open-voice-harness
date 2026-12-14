import { expect, test } from 'bun:test';
import { openApiValue } from '../../scripts/openapi';
import runtime from '../../schemas/runtime.json';
import openapi from '../../schemas/openapi.json';
import { messageTools } from '../../packages/server/src/ingress/generated/message-tools';

test('only annotated response enums become extensible in generated OpenAPI, runtime inputs remain closed', () => {
  expect(
    openApiValue({
      anyOf: [
        { type: 'string', enum: ['a'], 'x-extensible-enum': ['a'] },
        { type: 'string', enum: ['b'] },
      ],
    }),
  ).toEqual({
    anyOf: [
      { type: 'string', 'x-extensible-enum': ['a'] },
      { type: 'string', enum: ['b'] },
    ],
  });
  expect(openApiValue(null)).toBeNull();
  expect(runtime.$defs.ConfigLayer.properties.auth.properties.mode.enum).toEqual([
    'none',
    'token',
    'oidc',
  ]);
  expect(runtime.$defs.RuntimeConfig.properties.auth.properties.mode.enum).toEqual([
    'none',
    'token',
    'oidc',
  ]);
  const response = openapi.components.schemas.RuntimeConfig.properties.auth.properties.mode;
  expect(response).toEqual({ type: 'string', 'x-extensible-enum': ['none', 'token', 'oidc'] });
});

test('linked replies are absent from MCP, REST and the Live catalog', () => {
  const { NotifyInput, McpNotifyInput, MessageData } = openapi.components.schemas;
  for (const schema of [NotifyInput, McpNotifyInput, MessageData])
    expect(schema.properties).not.toHaveProperty('in_reply_to');
  const notify = messageTools.find((tool) => tool.name === 'notify');
  expect(notify?.inputSchema.properties).not.toHaveProperty('in_reply_to');
  expect(openapi['x-agent-tools']).not.toHaveProperty('session_questions');
});

test('OpenAPI rejects an invalid sunset date on a schema field', () => {
  expect(() =>
    openApiValue({ properties: { reply: { deprecated: true, 'x-sunset': '2026-02-30' } } }),
  ).toThrow('components.schemas.properties.reply: x-sunset must be a valid UTC date');
});
