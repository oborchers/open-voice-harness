import type { CanvasCommand } from '../contracts';
import { InputError } from '../contracts';
import { clamp } from './grid';
import { viewOf, type Item } from './items';
import { membersOf, one, requireOnCanvas, several, severalOnCanvas, type Run } from './targets';

export function fold(run: Run): void {
  const folded = run.command.action === 'fold';
  for (const item of severalOnCanvas(run)) viewOf(item, 'desk').folded = folded;
}

export function pin(run: Run): void {
  const pinned = run.command.action === 'pin';
  for (const item of severalOnCanvas(run)) item.pinned = pinned;
}

/** The steps of the text size, as browsers have them. */
const levels = [75, 90, 100, 110, 125, 150, 175, 200, 250, 300];

export function wantedZoom(command: CanvasCommand, now: number): number {
  const level = asked(command, now);
  return clamp(level, levels[0]!, levels.at(-1)!);
}

function asked({ percent, step, by_percent }: CanvasCommand, now: number): number {
  const forms = [percent, step, by_percent].filter((form) => form !== undefined);
  if (forms.length !== 1) throw new InputError('zoom needs one of percent, step and by_percent');
  if (percent !== undefined) return percent;
  if (by_percent !== undefined) return now * (1 + by_percent / 100);
  const next =
    step === 1 ? levels.find((level) => level > now) : levels.filter((level) => level < now).at(-1);
  return next ?? now;
}

export function zoom(run: Run): Item {
  const target = requireOnCanvas(one(run));
  const view = viewOf(target, run.screen);
  view.zoom = wantedZoom(run.command, view.zoom);
  return target;
}

export function group(run: Run): void {
  const { name } = run.command;
  if (name === undefined) throw new InputError('group needs name');
  for (const item of severalOnCanvas(run)) item.set = name;
}

/** Dissolves a set by its name, or takes the named items out of theirs. */
export function ungroup(run: Run): void {
  const { name, item, items, set } = run.command;
  const dissolved = name === undefined ? [] : membersOf(run, name);
  const single = item === undefined && items === undefined && set === undefined;
  const others = name !== undefined && single ? [] : several(run);
  for (const member of [...dissolved, ...others]) member.set = null;
}
