import type { HttpDeclaration, HttpRuntime, HttpRequest, JsonValue } from '@ovh/core/contracts';
import { builtinDefinitions } from './generated/builtins';
import type { Tools } from './registry';

function args(value: JsonValue): { [key: string]: JsonValue } {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('HTTP arguments must be an object');
  return value;
}
function argument(input: { [key: string]: JsonValue }, key: string): JsonValue {
  const value = input[key];
  if (value === undefined) throw new Error(`Missing HTTP template argument: ${key}`);
  return value;
}
function scalar(value: JsonValue): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}
function template(text: string, input: { [key: string]: JsonValue }, url = false): string {
  return text.replace(/\{([A-Za-z0-9_]+)\}/g, (_match, key: string) => {
    const value = scalar(argument(input, key));
    if (url && (value === '.' || value === '..'))
      throw new Error('HTTP URL dot segments are not allowed');
    return url ? encodeURIComponent(value) : value;
  });
}
function bodyTemplate(value: JsonValue, input: { [key: string]: JsonValue }): JsonValue {
  if (typeof value === 'string') {
    const match = /^\{([A-Za-z0-9_]+)\}$/.exec(value);
    return match ? argument(input, match[1]!) : template(value, input);
  }
  if (Array.isArray(value)) return value.map((part) => bodyTemplate(part, input));
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, part]) => [key, bodyTemplate(part, input)]),
    );
  return value;
}
export function httpRequest(tool: HttpDeclaration, value: JsonValue): HttpRequest {
  const input = args(value);
  const url = template(tool.url, input, true);
  if (new URL(url).origin !== new URL(tool.url).origin)
    throw new Error('HTTP template changed origin');
  const headers = Object.fromEntries(
    Object.entries(tool.headers ?? {}).map(([name, value]) => [
      name,
      typeof value === 'string' ? template(value, input) : value,
    ]),
  );
  return {
    tool,
    ...(tool.privateOrigins ? { privateOrigins: tool.privateOrigins } : {}),
    url,
    headers,
    ...(tool.body === undefined ? {} : { body: JSON.stringify(bodyTemplate(tool.body, input)) }),
  };
}
export function httpTools(
  tools: Tools,
  declarations: HttpDeclaration[],
  runtime: HttpRuntime,
): string[] {
  const names: string[] = [];
  for (const tool of declarations) {
    const effect = ['GET', 'HEAD', 'OPTIONS'].includes(tool.method) ? 'read' : 'write';
    tools.registerExternal(
      {
        name: tool.name,
        description: tools.externalDescription(
          `http:${tool.name}`,
          `${tool.description} HTTP ${tool.method}, ${effect}, effect guarantee gated.`,
        ),
        parameters: tool.parameters,
      },
      (input, signal) => runtime.execute(httpRequest(tool, input), signal),
      `http:${tool.name}`,
      (input) => ({
        name: tool.name,
        input: { arguments: input, method: tool.method, effect, effectGuarantee: 'gated' },
      }),
    );
    names.push(tool.name);
  }
  if (declarations.length) {
    const definition = builtinDefinitions.find((tool) => tool.name === 'http_result')!;
    tools.registerTool(
      definition,
      (value) => {
        const input = args(value);
        return Promise.resolve(
          runtime.page(
            typeof input['result_id'] === 'string' ? input['result_id'] : '',
            typeof input['offset'] === 'number' ? input['offset'] : 0,
            typeof input['length'] === 'number' ? input['length'] : undefined,
          ),
        );
      },
      'http:result',
    );
    names.push('http_result');
  }
  return names;
}
