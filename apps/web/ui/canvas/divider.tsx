/** The line between what the feedback is about and its text, which can be dragged. */
import { useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { surface } from './bench-geometry';
import { divider, type Desk } from './desk';
import { useDrag, type Drag } from './use-drag';

const percent = (value: number) => (value * 100) / surface.w;

export function Divider({ desk }: { desk: Desk }) {
  const held = useRef<{ from: number; left: number; width: number }>({
    from: divider.start,
    left: 0,
    width: 1,
  });
  const split = desk.feedback!.split;
  const drag: Drag = {
    start: () => (held.current.from = split),
    move: (_dx, _dy, at) =>
      desk.divide(((at.x - held.current.left) * surface.w) / held.current.width),
    cancel: () => desk.divide(held.current.from),
  };
  const press = useDrag(drag);
  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    const box = event.currentTarget.closest('[data-surface]')!.getBoundingClientRect();
    Object.assign(held.current, { left: box.left, width: box.width || 1 });
    press(event);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const step = { ArrowLeft: -divider.step, ArrowRight: divider.step }[event.key];
    if (!step) return;
    event.preventDefault();
    desk.divide(split + step);
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Width of the two sides"
      aria-valuenow={Math.round(percent(split))}
      aria-valuemin={Math.round(percent(divider.least))}
      aria-valuemax={Math.round(percent(divider.most))}
      tabIndex={0}
      className="bench-split"
      style={{ left: `${percent(split)}%` }}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
    />
  );
}
