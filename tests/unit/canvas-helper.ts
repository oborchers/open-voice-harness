import type {
  ArtifactId,
  CanvasCommand,
  CanvasItem,
  CanvasResult,
  Session,
} from '@ovh/core/contracts';
import { clock, harness } from './helpers';

export const agent = { principal: 'agent', user: false };
export const user = { principal: 'operator', user: true };

/** A store whose clock can move, with texts to put on the canvas of the folder /project. */
export function canvas() {
  let now = Date.parse(clock.now());
  const base = harness(undefined, { now: () => new Date(now).toISOString() });
  const { store } = base;
  let texts = 0;
  let session: Session | undefined;
  const workspace =
    (folder = '/project') =>
    (command: CanvasCommand, caller = agent) =>
      store.workspace.canvas.run(folder, caller, command);
  const text = (title = `Text ${texts + 1}`, folder = '/project'): ArtifactId => {
    const id = `art_${String(++texts).padStart(26, '0')}` as ArtifactId;
    if (session?.folder !== folder) session = store.create(folder);
    store.artifacts.create(session.id, {
      id,
      title,
      text: '',
      changedBy: { kind: 'client', name: 'planner' },
    });
    return id;
  };
  const run = workspace();
  return {
    ...base,
    run,
    workspace,
    text,
    session: () => session!,
    wait: (ms: number) => void (now += ms),
    now: () => now,
    /** Opens a new text and returns its item. */
    open: (caller = agent, extra: Partial<CanvasCommand> = {}): CanvasItem => {
      const ref = text();
      const result = run({ action: 'open', ref, ...extra }, caller);
      return result.items.find((item) => item.ref === ref)!;
    },
    item: (named: number | string): CanvasItem => {
      const { items } = run({ action: 'list' });
      return items.find((item) => item.number === named || item.ref === named)!;
    },
  };
}

export const desk = (item: CanvasItem) => item.views.find((view) => view.class === 'desk')!;
export const rect = (item: CanvasItem) => {
  const { x, y, w, h } = desk(item);
  return { x, y, w, h };
};
export const numbers = (result: CanvasResult) => result.items.map((item) => item.number);
export const shown = (result: CanvasResult) =>
  result.items.filter((item) => item.on_canvas && desk(item) !== undefined && !desk(item).shelved);
