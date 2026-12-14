import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { mcpGrantLockTimeoutMessage } from '@ovh/core/contracts';

// Surface contention before the CLI's five-second probe deadline.
export const mcpGrantProbeWaitMs = 3000;

export class McpGrantLockTimeout extends Error {
  constructor() {
    super(mcpGrantLockTimeoutMessage);
  }
}

export async function withMcpGrantLock<T>(
  state: string,
  key: string,
  signal: AbortSignal | undefined,
  work: () => Promise<T>,
  waitMs?: number,
): Promise<T> {
  const directory = join(state, 'oauth-locks');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  // SQLite releases its file lock if the CLI or service exits during a token exchange.
  const db = new Database(join(directory, `${key}.sqlite`), { create: true });
  try {
    await lock(db, signal, waitMs);
    return await work();
  } finally {
    db.close();
  }
}

async function lock(db: Database, signal?: AbortSignal, waitMs?: number): Promise<void> {
  const deadline = waitMs === undefined ? undefined : AbortSignal.timeout(waitMs);
  for (;;) {
    signal?.throwIfAborted();
    if (deadline?.aborted) throw new McpGrantLockTimeout();
    try {
      db.exec('BEGIN IMMEDIATE');
      return;
    } catch (error) {
      if ((error as { code?: string }).code !== 'SQLITE_BUSY') throw error;
      await Bun.sleep(25);
    }
  }
}
