import type { CanvasCommand, CanvasPresent } from '../contracts';
import { InputError } from '../contracts';
import type { Item } from './items';
import type { CanvasPorts } from './ports';
import { find, label, requireOnCanvas, type Run } from './targets';

type ViewAction = CanvasPresent['action'];
const viewActions: readonly string[] = ['focus', 'enlarge', 'restore', 'overview'];

export const isView = (action: CanvasCommand['action']): action is ViewAction =>
  viewActions.includes(action);

/** A highlighted or enlarged item has to show: not in the inbox and not in the shelf. */
function showing(run: Run, item: Item, screen: string): Item {
  requireOnCanvas(item);
  // A call or one browser is looked up by the class that the command names.
  const kind = screen === 'desk' || screen === 'phone' ? screen : run.screen;
  if (item.views[kind]?.shelved)
    throw new InputError(`${label(item)} is in the shelf. Open it first`);
  return item;
}

function targetOf(run: Run, action: ViewAction, screen: string): Item | undefined {
  const { item } = run.command;
  if (item === undefined) {
    if (action === 'enlarge') throw new InputError('enlarge needs item');
    return;
  }
  return action === 'restore' ? find(run, item) : showing(run, find(run, item), screen);
}

/** Changes how a screen looks at the canvas. Nothing is stored or logged, so undo has no part. */
export function presentView(ports: CanvasPorts, run: Run, action: ViewAction): Item | undefined {
  const { screen = run.screen, show = true } = run.command;
  if (action === 'overview') {
    if (screen === 'phone')
      throw new InputError('overview is not available on the phone, which has no windows');
    ports.announce(run.folder, 'canvas.present', [], { action, screen, show });
    return;
  }
  const target = targetOf(run, action, screen);
  const data = { action, screen, ...(target && { item: target.id }) };
  ports.announce(run.folder, 'canvas.present', target ? [target.id] : [], data);
  return target;
}
