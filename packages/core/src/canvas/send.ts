import { InputError, type Order } from '../contracts';
import type { Item } from './items';
import type { CanvasPorts } from './ports';
import { several, type Run } from './targets';

/** The things of a command as an order names them. A fixed window is no thing to hand on. */
function things(ports: CanvasPorts, folder: string, items: Item[]) {
  return items.map(({ ref, number }) => {
    const subject = ports.subject(folder, ref);
    if (!subject || number === null) throw new InputError(`${ref} cannot be sent`);
    return { ref, number, kind: subject.kind, title: subject.title };
  });
}

/**
 * `send` gives things of the canvas to a recipient with one instruction, `withdraw` takes that
 * back. Neither arranges anything, so neither is a step that `undo` takes back.
 */
export function handOn(ports: CanvasPorts, run: Run): { order: Order; items: Item[] } {
  const { action, order: id, to, text } = run.command;
  let order: Order;
  if (action === 'withdraw') {
    if (!id) throw new InputError('withdraw needs order');
    order = ports.orders.withdraw(run.folder, run.author, id);
  } else {
    if (!to || !text?.trim()) throw new InputError('send needs to and text');
    const items = things(ports, run.folder, several(run));
    order = ports.orders.give(run.folder, run.author, { to, text, items });
  }
  const sent = new Set(order.items.map(({ ref }) => ref));
  return { order, items: run.items.filter(({ ref }) => sent.has(ref)) };
}
