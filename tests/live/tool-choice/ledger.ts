/**
 * What the paid probes have spent, in one file outside the repository that every worktree shares,
 * and the lock that keeps two release checks of one provider apart. An amount is set aside before
 * each call and replaced by what it counted. A crash leaves it set aside, so it counts in full.
 *
 * `OVH_PROBE_MONTH_USD` and `OVH_PROBE_RELEASE_USD` change a limit or switch it off with `off`.
 * Every amount is booked all the same. `OVH_PROBE_TARGET` names the version that a run is for.
 */
import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const monthLimitUsd = 20;
export const releaseLimitUsd = 5;

export const stateFolder = () =>
  join(process.env['XDG_STATE_HOME'] || join(homedir(), '.local', 'state'), 'ovh-probe');

/** Null: switched off. */
export interface Limits {
  month: number | null;
  release: number | null;
}

function limit(name: string, fallback: number): number | null {
  const given = process.env[name];
  if (given === 'off') return null;
  const usd = given === undefined ? fallback : Number(given);
  if (!(usd >= 0) || given === '') throw new Error(`${name} takes an amount in USD or off`);
  return usd;
}

export interface LedgerOptions {
  probe: string;
  /** The version that this spend is for. Without one only the month limits it. */
  target?: string | undefined;
  folder?: string;
  limits?: Limits;
  now?: () => Date;
}

export class SpendLedger {
  /** Why the last amount did not fit. */
  stopped: string | undefined;
  private readonly database: Database;
  private readonly limits: Limits;
  private readonly target: string | undefined;
  constructor(private readonly options: LedgerOptions) {
    this.target = options.target ?? process.env['OVH_PROBE_TARGET'];
    if (this.target !== undefined && !/^\d+\.\d+\.\d+$/.test(this.target))
      throw new Error(`${this.target} is no version, such as 1.2.3`);
    this.limits = options.limits ?? {
      month: limit('OVH_PROBE_MONTH_USD', monthLimitUsd),
      release: limit('OVH_PROBE_RELEASE_USD', releaseLimitUsd),
    };
    const folder = options.folder ?? stateFolder();
    mkdirSync(folder, { recursive: true });
    this.database = new Database(join(folder, 'spend.sqlite'));
    this.database.run('PRAGMA busy_timeout = 10000');
    this.database.run(`CREATE TABLE IF NOT EXISTS spend (
      id INTEGER PRIMARY KEY, time TEXT NOT NULL, month TEXT NOT NULL, probe TEXT NOT NULL,
      spender TEXT NOT NULL, target TEXT, reserved_usd REAL NOT NULL, charged_usd REAL)`);
  }

  private booked(column: 'month' | 'target', value: string): number {
    const row = this.database
      .query<{ usd: number }, [string]>(
        `SELECT COALESCE(SUM(COALESCE(charged_usd, reserved_usd)), 0) AS usd
         FROM spend WHERE ${column} = ?`,
      )
      .get(value)!;
    return row.usd;
  }

  private refusal(month: string, usd: number): string | undefined {
    const over = (column: 'month' | 'target', value: string, most: number | null) => {
      if (most === null) return;
      const spent = this.booked(column, value);
      // The tolerance keeps a limit that divides evenly from losing its last run to rounding.
      return spent + usd > most + 1e-9
        ? `${most} USD for ${value} reached, ${spent.toFixed(2)} USD booked`
        : undefined;
    };
    return (
      over('month', month, this.limits.month) ??
      (this.target ? over('target', this.target, this.limits.release) : undefined)
    );
  }

  /** The booking of an amount, or undefined when it would pass a limit, see `stopped`. */
  reserve(spender: string, usd: number): number | undefined {
    const time = (this.options.now?.() ?? new Date()).toISOString();
    const month = time.slice(0, 7);
    // Immediate, so two processes cannot spend the same rest.
    return this.database
      .transaction(() => {
        this.stopped = this.refusal(month, usd);
        if (this.stopped) return undefined;
        const added = this.database.run(
          `INSERT INTO spend (time, month, probe, spender, target, reserved_usd)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [time, month, this.options.probe, spender, this.target ?? null, usd],
        );
        return Number(added.lastInsertRowid);
      })
      .immediate();
  }

  settle(booking: number, usd: number): void {
    this.database.run('UPDATE spend SET charged_usd = ? WHERE id = ?', [usd, booking]);
  }

  close(): void {
    this.database.close();
  }
}

/**
 * Books the whole cap of one probe before it spends anything. The returned call replaces it with
 * what the probe counted, and a probe that cannot tell never calls it.
 */
export function book(probe: string, spender: string, capUsd: number): (usd: number) => void {
  const ledger = new SpendLedger({ probe });
  const booking = ledger.reserve(spender, capUsd);
  if (booking === undefined) throw new Error(`Cost limit: ${ledger.stopped}`);
  return (usd) => ledger.settle(booking, usd);
}

/**
 * Holds the release check of one provider for this process, across every worktree. The system
 * releases it when the process ends in whatever way.
 */
export function lockProvider(provider: string, folder = stateFolder()): () => void {
  mkdirSync(folder, { recursive: true });
  const database = new Database(join(folder, `release-${provider}.lock`));
  try {
    database.run('BEGIN EXCLUSIVE');
  } catch (error) {
    database.close();
    throw new Error(`Another release check of ${provider} is running`, { cause: error });
  }
  return () => database.close();
}
