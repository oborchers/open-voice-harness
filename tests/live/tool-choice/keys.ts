/**
 * Takes the provider keys out of the environment before anything else runs, and removes them from
 * everything the probe prints or writes.
 */
export type Environment = Record<string, string | undefined>;

export function takeKeys(env: Environment, names: readonly string[]) {
  const values = new Map<string, string>();
  for (const name of names) {
    const value = env[name];
    if (value) values.set(name, value);
    delete env[name];
  }
  const secrets = [...values.values()].flatMap((value) => [value, encodeURIComponent(value)]);
  return {
    get: (name: string) => values.get(name),
    redact: (text: string) =>
      secrets.reduce((result, secret) => result.replaceAll(secret, '[redacted]'), text),
  };
}
export type Keys = ReturnType<typeof takeKeys>;

const channels = ['log', 'info', 'warn', 'error', 'debug'] as const;

/** Runtime diagnostics reach the console too. Returns how to restore it. */
export function redactConsole(redact: (text: string) => string, target: Console = console) {
  const text = (arg: unknown) => (typeof arg === 'string' ? arg : Bun.inspect(arg));
  const originals = channels.map((channel) => {
    const original = Reflect.get(target, channel) as (...args: unknown[]) => void;
    target[channel] = (...args: unknown[]) =>
      original.call(target, redact(args.map(text).join(' ')));
    return [channel, original] as const;
  });
  return () => {
    for (const [channel, original] of originals) Reflect.set(target, channel, original);
  };
}
