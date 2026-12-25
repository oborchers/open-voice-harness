import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** A home that already looked for a release today, so that starting `ovh` asks GitHub nothing. */
export function lookedToday(home: string, latest?: string): void {
  mkdirSync(join(home, 'state'), { recursive: true, mode: 0o700 });
  writeFileSync(
    join(home, 'state/update-seen.toml'),
    `checkedAt = ${Date.now()}\n${latest ? `latest = "${latest}"\n` : ''}`,
  );
}
