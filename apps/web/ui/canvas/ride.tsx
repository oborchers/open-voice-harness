import { useLayoutEffect, useRef, type CSSProperties, type HTMLAttributes } from 'react';
import { cn } from '../cn';
import { cardLayer, transform, worldLayer, type Camera } from './camera';

interface RideProps extends HTMLAttributes<HTMLDivElement> {
  /** Out of sight and out of reach. */
  away: boolean;
  /** Where the camera draws the layer. Absent where it is drawn as it is. */
  camera: Camera | undefined;
}

/** One layer of the stage, which a ride moves and fades. */
export function Ride({ away, camera, className, style, ...props }: RideProps) {
  const placed: CSSProperties = { ...style, transform: camera ? transform(camera) : 'none' };
  return (
    <div
      {...props}
      className={cn('ride', className)}
      data-away={away ? '' : undefined}
      inert={away}
      style={placed}
    />
  );
}

/** Where a layer is drawn just now, also half way through a ride. */
function standing(layer: HTMLElement): Camera {
  const found = /matrix\(([^)]+)\)/.exec(getComputedStyle(layer).transform)?.[1];
  if (!found) return { x: 0, y: 0, k: 1 };
  const [k = 1, , , , x = 0, y = 0] = found.split(',').map(Number);
  return { k, x, y };
}

/** Puts a layer somewhere at once, while it goes on fading. */
function hold(layer: HTMLElement, at: Camera): void {
  layer.style.transition = 'opacity 300ms, visibility 300ms';
  layer.style.transform = transform(at);
}

/**
 * Starts each ride to or from the card with both layers on one another, wherever the one in view
 * stands just then: after another card came, or before an earlier ride arrived. Both layers start
 * anew, so that they also take the same time. `at` is the camera at the tile of the card.
 */
export function useRegistered(stage: HTMLElement | null, at: Camera, away: boolean): void {
  const held = useRef(away);
  useLayoutEffect(() => {
    const before = held.current;
    held.current = away;
    const [card, world] = stage?.querySelectorAll<HTMLElement>(':scope > .ride') ?? [];
    if (before === away || !card || !world) return;
    const targets = [card, world].map((layer) => layer.style.transform);
    const shown = standing(away ? card : world);
    hold(card, away ? shown : cardLayer(shown, at));
    hold(world, away ? worldLayer(shown, at) : shown);
    // The browser takes these places before the ride is allowed again.
    card.getBoundingClientRect();
    for (const [index, layer] of [card, world].entries()) {
      layer.style.transition = '';
      layer.style.transform = targets[index]!;
    }
    // Only the change of direction starts a ride; `at` is read as it is then.
  }, [stage, away, at]);
}
