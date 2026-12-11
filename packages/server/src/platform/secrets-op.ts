import { commandEnvironment } from './tool-process';

export type SecretCommand = (args: string[], input?: string) => Promise<string>;
const secretCommand: SecretCommand = async (args, input) => {
  const child = Bun.spawn(['op', ...args], {
    env: {
      ...commandEnvironment(),
      ...Object.fromEntries(
        ['OP_ACCOUNT', 'OP_SERVICE_ACCOUNT_TOKEN', 'OP_CONNECT_HOST', 'OP_CONNECT_TOKEN'].flatMap(
          (key) => (process.env[key] === undefined ? [] : [[key, process.env[key]]]),
        ),
      ),
    },
    stdin: input === undefined ? 'ignore' : new Blob([input]),
    stdout: 'pipe',
    stderr: 'ignore',
    timeout: 15000,
  });
  const output = await new Response(child.stdout).text();
  if ((await child.exited) !== 0) throw new Error('Secret store op: unavailable');
  return output;
};
function parts(name: string): [string, string, string] {
  const match =
    /^([A-Za-z0-9_][A-Za-z0-9_ .-]*)\/([A-Za-z0-9_][A-Za-z0-9_ .-]*)\/([A-Za-z0-9_-]+)$/.exec(name);
  if (!match) throw new Error('Secret store op: use vault/item/field identifiers');
  return [match[1]!, match[2]!, match[3]!];
}
export function opStore(run: SecretCommand = secretCommand) {
  return {
    async get(name: string): Promise<string> {
      parts(name);
      try {
        return await run(['read', `op://${name}`, '--no-newline']);
      } catch {
        throw new Error('Secret store op: unavailable');
      }
    },
    async set(name: string, value: string): Promise<void> {
      const [vault, item, field] = parts(name);
      if (!value) throw new Error('Secret store op: invalid');
      try {
        const template = JSON.parse(
          await run(['item', 'get', item, '--vault', vault, '--format', 'json']),
        ) as {
          fields: { id: string; value?: string }[];
        };
        const target = template.fields.find((entry) => entry.id === field);
        if (!target) throw new Error('Missing field');
        target.value = value;
        await run(['item', 'edit', item, '--vault', vault], JSON.stringify(template));
      } catch {
        throw new Error('Secret store op: unavailable');
      }
    },
  };
}
