import { Database } from 'bun:sqlite';
import type { Event } from '@ovh/core/contracts';
import { capture, parseReplay, scenarios } from '../tests/replay/format';

const [mode, ...args] = process.argv.slice(2);
if (mode === 'capture') {
  const [scenario, copy, from, to, destination, session] = args;
  if (!scenarios.includes(scenario as never) || !copy || !destination)
    throw new Error(
      'Usage: bun run replay capture <scenario> <copied.sqlite> <fromSeq> <toSeq> <output.json> [sessionId]',
    );
  const db = new Database(copy, { readonly: true, strict: true });
  try {
    const sessions = db
      .query(
        'SELECT DISTINCT session_id FROM events WHERE seq BETWEEN ? AND ? AND session_id IS NOT NULL',
      )
      .all(Number(from), Number(to)) as { session_id: string }[];
    if (!session && sessions.length !== 1) throw new Error('Choose exactly one session');
    const rows = db
      .query('SELECT value FROM events WHERE session_id=? AND seq BETWEEN ? AND ? ORDER BY seq')
      .all(session ?? sessions[0]!.session_id, Number(from), Number(to)) as { value: string }[];
    const replay = capture(
      rows.map((r) => JSON.parse(r.value) as Event),
      scenario as (typeof scenarios)[number],
      Number(from),
      Number(to),
    );
    if (await Bun.file(destination).exists()) throw new Error('Output already exists');
    await Bun.write(destination, JSON.stringify(replay, null, 2) + '\n');
    console.log(`Recorded ${replay.events.length} neutral events. Review before committing.`);
  } finally {
    db.close();
  }
} else if (mode === 'run' && args.length === 1) {
  const path = args[0]!;
  parseReplay(await Bun.file(path).json());
  const child = Bun.spawn(
    ['bun', 'test', '--preload', './tests/unit/preload.ts', 'tests/unit/owner-replay.test.ts'],
    {
      env: { ...process.env, OVH_REPLAY_FIXTURE: path },
      stdout: 'inherit',
      stderr: 'inherit',
    },
  );
  process.exitCode = await child.exited;
} else {
  throw new Error(
    'Usage: bun run replay capture <scenario> <copied.sqlite> <fromSeq> <toSeq> <output.json> [sessionId], or bun run replay run <fixture.json>',
  );
}
