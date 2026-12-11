import { expect, test } from 'bun:test';
import { openApiValue } from '../../scripts/openapi';
import runtime from '../../schemas/runtime.json';
import openapi from '../../schemas/openapi.json';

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
