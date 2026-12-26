/**
 * The most one call can have cost, told by the cause of each amount that a provider left open. The
 * cost limit counts this, never a flat surcharge on what is known.
 */
import type { readUsage } from '@ovh/server';
import { missingAmount } from '../../../packages/core/src/usage/evidence';

type Usage = ReturnType<typeof readUsage>;
type Entry = Usage['evidence'][number];

export interface Billed {
  usage: Usage;
  /** When the call had ended. */
  until: string;
  /** The rate of a voice that is billed by time, or null. */
  usdPerMinute: number | null;
  /** The adapter's allowances of a voice that is billed by tokens, unclassified ones dearest. */
  allowanceUsd: number;
  /** Every turn finished without an error, so no step of the model was cut off unreported. */
  atRest: boolean;
}

/** A provider session without a final count of its time or tokens. */
const open = new Set(['connection_usage_pending', 'final_connection_usage_unconfirmed']);
const total = (entries: Entry[]) => entries.reduce((sum, { usd }) => sum + (usd ?? 0), 0);

/** The allowance covers tokens that were reported and not priced completely. */
function byTokens(voice: Entry[], allowanceUsd: number): number | undefined {
  const covered = ({ gap }: Entry) => !gap || open.has(gap) || gap === 'token_pricing_incomplete';
  return voice.every(covered) ? Math.max(total(voice), allowanceUsd) : undefined;
}

/** A provider session whose time is partly unreported counts for as long as it can have lasted. */
function byTime(voice: Entry[], until: string, usdPerMinute: number | null): number | undefined {
  if (voice.some(({ gap }) => gap && !open.has(gap))) return;
  let usd = 0;
  for (const providerGen of new Set(voice.map((entry) => entry.providerGen))) {
    const session = voice.filter((entry) => entry.providerGen === providerGen);
    const unconfirmed = session.find(({ gap }) => gap);
    if (!unconfirmed) usd += total(session);
    else if (usdPerMinute === null) return;
    else {
      const minutes = (Date.parse(until) - Date.parse(unconfirmed.time)) / 60_000;
      usd += Math.max(total(session), minutes * usdPerMinute);
    }
  }
  return usd;
}

/** Undefined when an open amount has no limit. Such a run counts as its reservation. */
export function boundUsd(billed: Billed): number | undefined {
  const { usage, until, usdPerMinute, allowanceUsd, atRest } = billed;
  const own = usage.evidence.filter(({ payer }) => payer !== 'external');
  const voice = own.filter(({ source }) => source === 'voice');
  const others = own.filter(({ source }) => source !== 'voice');
  if (usage.nextOffset !== null || !voice.length) return;
  if (own.some(({ payer }) => payer === 'unknown') || others.some(missingAmount)) return;
  // A step that was cut off before its report is in no allowance.
  if (allowanceUsd > 0 && !atRest) return;
  const spoken =
    allowanceUsd > 0 ? byTokens(voice, allowanceUsd) : byTime(voice, until, usdPerMinute);
  return spoken === undefined ? undefined : spoken + total(others);
}
