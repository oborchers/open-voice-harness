import { expect } from 'bun:test';

export async function rejects(promise: Promise<unknown>, message?: string): Promise<void> {
  const error: unknown = await promise.then(
    () => undefined,
    (value: unknown) => value,
  );
  expect(error).toBeInstanceOf(Error);
  if (message) expect((error as Error).message).toContain(message);
}
