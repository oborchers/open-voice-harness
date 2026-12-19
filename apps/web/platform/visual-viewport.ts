/** The layout viewport can extend behind the phone keyboard, especially in Safari. */
export function fitVisualViewport(element: HTMLElement, onResize?: () => void): () => void {
  const viewport = element.ownerDocument.defaultView?.visualViewport;
  if (!viewport) return () => {};
  const fit = () => {
    // Let the browser handle a user's pinch zoom normally.
    const fitted = viewport.scale === 1;
    element.style.setProperty('--visible-height', fitted ? `${viewport.height}px` : '100dvh');
    element.style.setProperty('--visible-top', fitted ? `${viewport.offsetTop}px` : '0px');
  };
  const resize = () => {
    // A reader who was at the end of the history stays there when the keyboard takes room.
    const reader = element.querySelector<HTMLElement>('.fade-top');
    const atEnd = !!reader && reader.scrollHeight - reader.scrollTop - reader.clientHeight <= 8;
    fit();
    if (viewport.scale !== 1) return;
    if (atEnd) reader.scrollTop = reader.scrollHeight;
    onResize?.();
  };
  fit();
  viewport.addEventListener('resize', resize);
  viewport.addEventListener('scroll', fit);
  return () => {
    viewport.removeEventListener('resize', resize);
    viewport.removeEventListener('scroll', fit);
    element.style.removeProperty('--visible-height');
    element.style.removeProperty('--visible-top');
  };
}
