/** The record of what the paid probes spent, and its limits. */
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProbeBudget } from '../live/tool-choice/budget';
import { SpendLedger, type LedgerOptions } from '../live/tool-choice/ledger';

const limits = { month: 1, release: 0.5 };

function folder(use: (open: (options?: Partial<LedgerOptions>) => SpendLedger) => void): void {
  const path = mkdtempSync(join(tmpdir(), 'ovh-ledger-'));
  const opened: SpendLedger[] = [];
  try {
    use((options = {}) => {
      const ledger = new SpendLedger({ probe: 'test', folder: path, limits, ...options });
      opened.push(ledger);
      return ledger;
    });
  } finally {
    for (const ledger of opened) ledger.close();
    rmSync(path, { recursive: true, force: true });
  }
}

test('holds each version and each month to its limit, across processes that come later', () => {
  folder((open) => {
    const first = open({ target: '1.2.3' });
    expect(first.reserve('a', 0.3)).toBeDefined();
    expect(first.reserve('a', 0.3)).toBeUndefined();
    expect(first.stopped).toBe('0.5 USD for 1.2.3 reached, 0.30 USD booked');
    // Another version has its own limit, and the month counts both.
    const next = open({ target: '1.2.4' });
    expect(next.reserve('a', 0.5)).toBeDefined();
    expect(next.reserve('a', 0.3)).toBeUndefined();
    expect(open().reserve('a', 0.3)).toBeUndefined();
    expect(open().reserve('a', 0.2)).toBeDefined();
  });
});

test('counts what a call counted, and in full when it never told', () => {
  folder((open) => {
    const ledger = open({ target: '1.2.3' });
    ledger.settle(ledger.reserve('a', 0.4)!, 0.1);
    expect(ledger.reserve('a', 0.4)).toBeDefined();
    // The process ends before it settles.
    expect(open({ target: '1.2.3' }).reserve('a', 0.1)).toBeUndefined();
  });
});

test('starts anew with each month', () => {
  folder((open) => {
    const at = (day: string) => open({ now: () => new Date(day) });
    expect(at('2030-01-31T23:59:00Z').reserve('a', 1)).toBeDefined();
    expect(at('2030-01-31T23:59:30Z').reserve('a', 0.1)).toBeUndefined();
    expect(at('2030-02-01T00:00:00Z').reserve('a', 1)).toBeDefined();
  });
});

test('books on with a limit switched off', () => {
  folder((open) => {
    const off = open({ target: '1.2.3', limits: { month: null, release: null } });
    expect(off.reserve('a', 30)).toBeDefined();
    expect(open({ target: '1.2.3' }).reserve('a', 0.1)).toBeUndefined();
  });
});

test('reads the limits from the environment', () => {
  folder((open) => {
    const names = ['OVH_PROBE_MONTH_USD', 'OVH_PROBE_RELEASE_USD', 'OVH_PROBE_TARGET'] as const;
    const before = names.map((name) => process.env[name]);
    try {
      process.env['OVH_PROBE_MONTH_USD'] = 'off';
      process.env['OVH_PROBE_RELEASE_USD'] = '2';
      process.env['OVH_PROBE_TARGET'] = '1.2.3';
      const ledger = open({ limits: undefined as never });
      expect(ledger.reserve('a', 2)).toBeDefined();
      expect(ledger.reserve('a', 0.1)).toBeUndefined();
      process.env['OVH_PROBE_RELEASE_USD'] = 'no';
      expect(() => open({ limits: undefined as never })).toThrow('USD or off');
      expect(() => open({ target: 'v1' })).toThrow('no version');
    } finally {
      names.forEach((name, index) => {
        if (before[index] === undefined) delete process.env[name];
        else process.env[name] = before[index];
      });
    }
  });
});

test('counts a run without an upper bound as its whole cap', () => {
  folder((open) => {
    const ledger = open({ target: '1.2.3' });
    const budget = new ProbeBudget(5, ledger);
    const reserved = budget.reserve('a', 0.1, 0.04)!;
    budget.charge('a', { knownUsd: 0.02, transcriptionUsd: 0.01 }, reserved);
    // 0.11 booked of 0.5.
    expect(open({ target: '1.2.3' }).reserve('a', 0.4)).toBeUndefined();
    expect(open({ target: '1.2.3' }).reserve('a', 0.39)).toBeDefined();
  });
});

test('starts no run whose transcriptions no longer fit', () => {
  folder((open) => {
    expect(new ProbeBudget(0.1).reserve('a', 0.08, 0.04)).toBeUndefined();
    const budget = new ProbeBudget(5, open({ target: '1.2.3' }));
    expect(budget.reserve('a', 0.48, 0.04)).toBeUndefined();
    // A run that broke off counts all that was held for it.
    expect(budget.reserve('a', 0.2, 0.04)).toBe(0.2);
    budget.lose();
    expect(budget.spentUsd).toBeCloseTo(0.24);
  });
});

test('the budget holds the cap of a run and settles what it counted', () => {
  folder((open) => {
    const ledger = open({ target: '1.2.3' });
    const budget = new ProbeBudget(5, ledger);
    const reserved = budget.reserve('a', 0.08, 0.07)!;
    expect(reserved).toBe(0.08);
    budget.charge('a', { knownUsd: 0.01, boundUsd: 0.02, transcriptionUsd: 0.01 }, reserved);
    // 0.03 booked, so 0.47 are left of 0.5.
    expect(open({ target: '1.2.3' }).reserve('a', 0.47)).toBeDefined();
    expect(budget.reserve('a', 0.08, 0.07)).toBeUndefined();
    expect(ledger.stopped).toContain('1.2.3');
  });
});
