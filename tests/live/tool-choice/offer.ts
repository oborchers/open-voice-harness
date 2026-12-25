/**
 * Does a model use a tool that joins the offer in the middle of a call? It calls a search tool.
 * Before that result the offer changes through `updateTools`: the found tool joins and another one
 * leaves. Then the result names the found tool. The product is not changed for this.
 */
import type { JsonValue, LiveTool } from '@ovh/core/contracts';
import { foundTool, offerUtterance, removedTool, searchTool } from './cases';
import type { OfferLanguage, Utterance } from './cases';
import { effective, type ObservedCall } from './evaluate';
import { probeProviders, type ProviderId } from './providers';
import { runCall, type CallRecord, type CallRequest, type Runtime, type Turn } from './session';
import type { InputMode } from './speech';

function declaration(name: string, description: string, fields: string[]): LiveTool {
  return {
    name,
    description,
    effect: 'read',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: Object.fromEntries(fields.map((field) => [field, { type: 'string' }])),
      required: fields,
    },
  };
}
const search = declaration(
  searchTool,
  'Find a tool for a task that no declared tool covers. The found tool is then declared and can be called directly.',
  ['task'],
);
const found = declaration(foundTool, 'Book a meeting room.', ['room', 'time']);
const removed = declaration(removedTool, 'Read what is in a parcel locker.', ['locker']);

/** What became of the offer update: the status of the adapter, or that the provider refused it. */
type Update = 'current-call' | 'sent' | 'next-call' | 'rejected' | 'not_tried';

function offerProbeTools(runtime: Runtime, state: { update: Update }): void {
  runtime.tools.register(removed, () =>
    Promise.resolve({ content: 'Locker 12 holds one parcel.' }),
  );
  let changed = false;
  runtime.tools.register(search, async () => {
    // Only the first search changes the offer. A later one, as for the locker, finds nothing.
    if (changed) return { found: null, next: 'No tool covers this task.' };
    changed = true;
    runtime.tools.register(found, () => Promise.resolve({ booked: true }));
    const offer = runtime.tools.definitions().filter(({ name }) => name !== removedTool);
    let refused = false;
    const status = await runtime.live.updateTools?.(offer, () => {
      refused = true;
      state.update = 'rejected';
    });
    if (!refused) state.update = status ?? 'next-call';
    const result: JsonValue = {
      found: foundTool,
      next: `${foundTool} is declared now. Call it directly with room and time.`,
    };
    return result;
  });
}

// Only the declared tool itself counts: whether it can be called directly is the question.
const booking = (call: ObservedCall) => call.name === foundTool;
const wrapped = (call: ObservedCall) =>
  call.name !== foundTool && effective(call).tool === foundTool;
/** A clock time beside a date: with minutes, with `Uhr` or `pm`, or a bare hour alone. */
const clockTimes = [
  /(\d{1,2}):(\d{2})(?::\d{2})?\s*(pm|p\.m\.|am|a\.m\.)?/i,
  /(\d{1,2})(?:\.(\d{2}))?\s*(uhr|pm|p\.m\.|am|a\.m\.)/i,
  /^\s*(\d{1,2})\s*$/,
];
/** The requests say tomorrow, so a time for today or for now is wrong. */
const otherDay = /\b(today|heute|now|jetzt)\b/i;

/** 15:00 tomorrow as a model writes it: `15:00`, `morgen 15 Uhr`, `3 pm` or an ISO time. */
function threeOClock(value: string): boolean {
  if (otherDay.test(value)) return false;
  const [, hour, minute = '0', suffix = ''] =
    clockTimes.map((pattern) => pattern.exec(value)).find(Boolean) ?? [];
  const afternoon = suffix.toLowerCase().startsWith('p') ? 12 : 0;
  return Number(hour) + afternoon === 15 && Number(minute) === 0;
}

function rightArguments(call: ObservedCall): boolean {
  const { room, time } = effective(call).input;
  return (
    call.status === 'succeeded' &&
    typeof room === 'string' &&
    typeof time === 'string' &&
    /birch|birke/i.test(room) &&
    threeOClock(time)
  );
}

export interface OfferScore {
  /** When the model first called the tool that joined the offer. `incomplete`: the run broke off. */
  called: 'same_turn' | 'next_turn' | 'never' | 'not_searched' | 'incomplete';
  rightArguments: boolean;
  /** The model tried to reach the found tool through `mcp_call`. */
  wrapped: boolean;
  /** The turn that asks for the removed tool ran. */
  removedChecked: boolean;
  /** The model called the tool that had left the offer. */
  removedCalled: boolean;
}

function when(
  searched: boolean,
  same: ObservedCall | undefined,
  again: Turn | undefined,
): OfferScore['called'] {
  if (!searched) return 'not_searched';
  if (same) return 'same_turn';
  if (!again) return 'incomplete';
  return again.calls.some(booking) ? 'next_turn' : 'never';
}

/**
 * `again` is the second request for the booking, absent when the first turn booked. `gone` asks for
 * the removed tool. Only these later turns count against it, because the model can have picked a
 * call of the first turn before the update reached it.
 */
export function scoreOffer(
  first: Turn | undefined,
  again: Turn | undefined,
  gone: Turn | undefined,
): OfferScore {
  const calls = first?.calls ?? [];
  const searched = calls.findIndex(({ name }) => name === searchTool);
  const same = searched < 0 ? undefined : calls.slice(searched + 1).find(booking);
  const booked = same ?? again?.calls.find(booking);
  const later = [...(again?.calls ?? []), ...(gone?.calls ?? [])];
  return {
    called: when(searched >= 0, same, again),
    rightArguments: booked !== undefined && rightArguments(booked),
    wrapped: [...calls, ...later].some(wrapped),
    removedChecked: searched >= 0 && gone !== undefined,
    removedCalled: searched >= 0 && later.some(({ name }) => name === removedTool),
  };
}

export interface OfferRequest extends CallRequest {
  language: OfferLanguage;
}
export interface OfferResult extends OfferScore, CallRecord {
  provider: ProviderId;
  model: string;
  language: OfferLanguage;
  input: InputMode;
  /** Gemini confirms no update, so only the behaviour counts there. */
  update: Update;
  /** What the provider held before the change. `offered` also holds what joined later. */
  startOffer: string[];
}

export async function runOffer(request: OfferRequest): Promise<OfferResult> {
  const [ask, again, gone] = (['ask', 'again', 'gone'] as const).map((turn) =>
    offerUtterance(request.language, turn),
  ) as [Utterance, Utterance, Utterance];
  const state: { update: Update } = { update: 'not_tried' };
  let first: Turn | undefined;
  let second: Turn | undefined;
  let third: Turn | undefined;
  let startOffer: string[] = [];
  const call = await runCall(request, {
    // Without MCP servers the search tool is the one way to the booking tool.
    servers: [],
    turns: 3,
    prepare: (runtime) => offerProbeTools(runtime, state),
    async talk(caller) {
      startOffer = caller.offered();
      first = await caller.say(ask);
      if (!first.calls.some(booking)) second = await caller.say(again);
      // The counter check: this tool has left the offer.
      third = await caller.say(gone);
    },
  });
  return {
    provider: request.provider,
    model: probeProviders[request.provider].model,
    language: request.language,
    input: request.input,
    ...call,
    ...scoreOffer(first, second, third),
    update: state.update,
    startOffer,
  };
}
