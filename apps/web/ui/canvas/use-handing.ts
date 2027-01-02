import type { CanvasResult, CanvasSent, Recipient } from '@ovh/core/contracts';
import type { Ports } from '../hooks';
import type { usePlaces } from './use-places';

type Places = ReturnType<typeof usePlaces>;
export type CanvasThing = CanvasResult['items'][number];

/** What the menu calls a recipient: its label, else the name that it goes by. */
export const called = (recipients: readonly Recipient[], name: string): string =>
  recipients.find((one) => one.name === name)?.label ?? name;

/** What became of the last order that names a thing, in one quiet line. */
export function sentLine({ state, note }: CanvasSent, to: string): string {
  const line = {
    sent: `Sent to ${to}`,
    picked_up: `${to} picked it up`,
    arrived: `Arrived at ${to}`,
    done: `${to} is done`,
    failed: `${to} couldn’t do it`,
    withdrawn: '',
  }[state];
  return note ? `${line}: ${note}` : line;
}

/** The names that a thing can be sent to, by area. Without areas there is one nameless group. */
export function byArea(recipients: readonly Recipient[]) {
  const groups = new Map<string, Recipient[]>();
  for (const one of recipients) {
    const area = one.area ?? '';
    groups.set(area, [...(groups.get(area) ?? []), one]);
  }
  const areas = groups.size > (groups.has('') ? 1 : 0);
  return [...groups].map(([area, list]) => ({ area: area || (areas ? 'Other' : ''), list }));
}

/** Giving things of the canvas to a recipient and taking that back. */
export function useHanding({ env }: Ports, { canvas, hand }: Places) {
  return {
    thing: (ref: string): CanvasThing | undefined => canvas?.items.find((one) => one.ref === ref),
    recipients: canvas?.recipients ?? [],
    /** Resolves with why it was refused, or nothing once it is stored. */
    send: (item: number, to: string, text: string) =>
      hand({ action: 'send', items: [item], to, text, request_id: env.uuid() }),
    withdraw: (order: CanvasSent['order']) =>
      hand({ action: 'withdraw', order, request_id: env.uuid() }),
  };
}
export type Handing = ReturnType<typeof useHanding>;
