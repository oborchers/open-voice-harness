import { useLayoutEffect, useRef, type CSSProperties, type HTMLAttributes } from 'react';
import { cn } from '../cn';
import { transform, type Camera } from './camera';

interface RideProps extends HTMLAttributes<HTMLDivElement> {
  /** Out of sight and out of reach. */
  away: boolean;
  /** Where the camera draws the layer. Absent where it is drawn as it is. */
  camera: Camera | undefined;
  /** Changes when something else stands here. Out of sight, the layer is then there at once. */
  what: string;
}

/**
 * One layer of the stage, which a ride moves and fades. A ride that turns back goes on from where
 * the layer is.
 */
export function Ride({ away, camera, what, className, style, ...props }: RideProps) {
  const layer = useRef<HTMLDivElement>(null);
  const held = useRef({ away, what });
  useLayoutEffect(() => {
    const before = held.current;
    held.current = { away, what };
    if (before.what === what || !(before.away && away)) return;
    const element = layer.current!;
    element.style.transition = 'none';
    // The browser takes the new place before the ride is allowed again.
    element.getBoundingClientRect();
    element.style.transition = '';
  }, [away, what]);
  const placed: CSSProperties = { ...style, transform: camera ? transform(camera) : 'none' };
  return (
    <div
      {...props}
      ref={layer}
      className={cn('ride', className)}
      data-away={away ? '' : undefined}
      inert={away}
      style={placed}
    />
  );
}
