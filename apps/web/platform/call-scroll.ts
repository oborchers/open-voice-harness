function canScrollUp(path: EventTarget[], view: Window): boolean {
  return path.some(
    (target) =>
      target instanceof Element &&
      target.scrollTop > 0 &&
      /^(auto|scroll|overlay)$/.test(view.getComputedStyle(target).overflowY),
  );
}

/** Safari can pull to refresh even with overscroll-behavior set on the viewport. */
export function preventCallOverscroll(view: Window): () => void {
  const { document } = view;
  const root = document.documentElement;
  let start: Touch | undefined;
  const began = (event: TouchEvent) => {
    start = event.touches.length === 1 ? event.touches[0] : undefined;
  };
  const moved = (event: TouchEvent) => {
    const touch = event.touches[0];
    if (!start || !touch || event.touches.length !== 1 || !event.cancelable) return;
    const down = touch.clientY - start.clientY;
    const across = Math.abs(touch.clientX - start.clientX);
    if (
      down > across &&
      (document.scrollingElement?.scrollTop ?? 0) <= 0 &&
      !canScrollUp(event.composedPath(), view)
    )
      event.preventDefault();
  };
  root.classList.add('call-no-overscroll');
  document.addEventListener('touchstart', began, { passive: true });
  document.addEventListener('touchmove', moved, { passive: false });
  return () => {
    root.classList.remove('call-no-overscroll');
    document.removeEventListener('touchstart', began);
    document.removeEventListener('touchmove', moved);
  };
}
