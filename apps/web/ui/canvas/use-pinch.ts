import { useEffect, useRef, type RefObject } from 'react';
import { typing } from '../../platform/typing';
import { dragging } from './use-drag';

/** One gesture is one step, also while the trackpad still sends. */
const rest = 450;

type Step = (closer: boolean, over: Element) => void;

/** Two fingers on the stage ride one distance: apart is closer, together is farther. */
export function usePinch(stage: RefObject<HTMLElement | null>, step: Step): void {
  const latest = useRef(step);
  useEffect(() => {
    latest.current = step;
  });
  useEffect(() => {
    const element = stage.current;
    if (!element) return;
    let turned = 0;
    let until = 0;
    const ride = (closer: boolean, event: Event) => {
      if (event.timeStamp < until || typing() || dragging()) return;
      until = event.timeStamp + rest;
      latest.current(closer, event.target as Element);
    };
    // Chromium and Firefox report the pinch of a trackpad as a wheel with Ctrl.
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      turned += event.deltaY;
      if (Math.abs(turned) < 30) return;
      ride(turned < 0, event);
      turned = 0;
    };
    // WebKit reports it as a gesture with a scale.
    const hold = (event: Event) => event.preventDefault();
    const gesture = (event: Event & { scale?: number }) => {
      event.preventDefault();
      const scale = event.scale ?? 1;
      if (scale > 1.15 || scale < 0.87) ride(scale > 1, event);
    };
    const listeners: [string, (event: never) => void][] = [
      ['wheel', wheel],
      ['gesturestart', hold],
      ['gesturechange', hold],
      ['gestureend', gesture],
    ];
    for (const [type, listener] of listeners)
      element.addEventListener(type, listener as EventListener, { passive: false });
    return () => {
      for (const [type, listener] of listeners)
        element.removeEventListener(type, listener as EventListener);
    };
  }, [stage]);
}
