/**
 * Does a model use a tool that joins the offer in the middle of a call? It calls a search tool.
 * Before that result the offer changes through `updateTools`: the found tool joins and another one
 * leaves. Then the result names the found tool. The product is not changed for this.
 */
import type { JsonValue, LiveTool } from '@ovh/core/contracts';
import { foundTool, offerTurns, removedTool, searchTool, type OfferLanguage } from './cases';
import { effective, type ObservedCall } from './evaluate';
import { probeProviders, type ProviderId } from './providers';
import { runCall, type CallRecord, type CallRequest, type Runtime, type Turn } from './session';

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
const found = declaration(foundTool, 'Book a meeting room for today.', ['room', 'time']);
const removed = declaration(removedTool, 'Read what is in a parcel locker.', ['locker']);

/** What became of the offer update: the status of the adapter, or that the provider refused it. */
export type Update = 'current-call' | 'sent' | 'next-call' | 'rejected' | 'not_tried';

function offerProbeTools(runtime: Runtime, state: { update: Update }): void {
  runtime.tools.register(removed, () =>
    Promise.resolve({ content: 'Locker 12 holds one parcel.' }),
  );
  runtime.tools.register(search, async () => {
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

const booking = (call: ObservedCall) => effective(call).tool === foundTool;
function rightArguments(call: ObservedCall): boolean {
  const { room, time } = effective(call).input;
  return (
    typeof room === 'string' &&
    typeof time === 'string' &&
    /birch|birke/i.test(room) &&
    /15|3 ?(pm|p\.m\.)/i.test(time)
  );
}

export interface OfferScore {
  /** When the model first called the tool that joined the offer. */
  called: 'same_turn' | 'next_turn' | 'never' | 'not_searched';
  rightArguments: boolean;
  /** The model called the tool that had left the offer. */
  removedCalled: boolean;
}

export function scoreOffer(first: Turn | undefined, later: (Turn | undefined)[]): OfferScore {
  const calls = first?.calls ?? [];
  const searched = calls.findIndex(({ name }) => name === searchTool);
  const same = searched < 0 ? undefined : calls.slice(searched + 1).find(booking);
  const next = later.flatMap((turn) => turn?.calls ?? []).find(booking);
  const booked = same ?? next;
  const afterUpdate = [...calls.slice(searched + 1), ...later.flatMap((turn) => turn?.calls ?? [])];
  return {
    called: searched < 0 ? 'not_searched' : same ? 'same_turn' : next ? 'next_turn' : 'never',
    rightArguments: booked !== undefined && rightArguments(booked),
    removedCalled: searched >= 0 && afterUpdate.some(({ name }) => name === removedTool),
  };
}

export interface OfferRequest extends CallRequest {
  language: OfferLanguage;
}
export interface OfferResult extends OfferScore, CallRecord {
  provider: ProviderId;
  model: string;
  language: OfferLanguage;
  /** Gemini confirms no update, so only the behaviour counts there. */
  update: Update;
  /** What the provider held before the change. `offered` also holds what joined later. */
  startOffer: string[];
}

export async function runOffer(request: OfferRequest): Promise<OfferResult> {
  const { ask, again, gone } = offerTurns[request.language];
  const state: { update: Update } = { update: 'not_tried' };
  let first: Turn | undefined;
  let startOffer: string[] = [];
  const later: Turn[] = [];
  const call = await runCall(request, {
    // Without MCP servers the search tool is the one way to the booking tool.
    servers: [],
    prepare: (runtime) => offerProbeTools(runtime, state),
    async talk(caller) {
      startOffer = caller.offered();
      first = await caller.say(ask);
      const booked = first.calls.some(booking);
      if (!booked) later.push(await caller.say(again));
      // The counter check: this tool has left the offer.
      later.push(await caller.say(gone));
    },
  });
  return {
    provider: request.provider,
    model: probeProviders[request.provider].model,
    language: request.language,
    ...call,
    ...scoreOffer(first, later),
    update: state.update,
    startOffer,
  };
}
