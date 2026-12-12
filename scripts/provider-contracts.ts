import Ajv from 'ajv';
import standaloneCode from 'ajv/dist/standalone/index.js';
import type { JSONSchema4 } from 'json-schema';
import { compile } from 'json-schema-to-typescript';

type Output = (path: string, value: string) => Promise<void>;
type Definitions = Record<string, JSONSchema4>;
const generated = 'packages/live/src/generated/';
const banner = '/* Generated from schemas/runtime.json. Do not edit. */';

export async function providerContracts(
  definitions: Definitions,
  shared: Definitions,
  output: Output,
) {
  const values = {
    JsonValue: shared['JsonValue']!,
    ...definitions,
  };
  const schema = {
    $id: 'https://json-schema.org/ovh/live-providers',
    $defs: values,
  };
  await output(
    generated + 'provider-contracts.ts',
    await compile(schema, 'ProviderContracts', {
      bannerComment: banner,
      unreachableDefinitions: true,
    }),
  );

  const ajv = new Ajv({ code: { source: true, esm: true }, strict: false });
  ajv.addSchema(schema);
  const names = Object.keys(definitions);
  const validators = Object.fromEntries(
    names.map((name) => [name, `${schema.$id}#/$defs/${name}`]),
  );
  await output(generated + 'provider-validators.js', standaloneCode(ajv, validators) + '\n');
  await output(
    generated + 'provider-validators.d.ts',
    names
      .map(
        (name) =>
          `export function ${name}(data: unknown): data is import('./provider-contracts').${name};`,
      )
      .join('\n') + '\n',
  );
}
