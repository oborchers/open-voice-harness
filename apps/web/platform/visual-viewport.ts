/** The layout viewport can extend behind the phone keyboard, especially in Safari. */
export function fitVisualViewport(element: HTMLElement): () => void {
  const viewport = element.ownerDocument.defaultView?.visualViewport;
  if (!viewport) return () => {};
  const fit = () => {
    // Let the browser handle a user's pinch zoom normally.
    const fitted = viewport.scale === 1;
    element.style.setProperty('--visible-height', fitted ? `${viewport.height}px` : '100dvh');
    element.style.setProperty('--visible-top', fitted ? `${viewport.offsetTop}px` : '0px');
  };
  fit();
  viewport.addEventListener('resize', fit);
  viewport.addEventListener('scroll', fit);
  return () => {
    viewport.removeEventListener('resize', fit);
    viewport.removeEventListener('scroll', fit);
    element.style.removeProperty('--visible-height');
    element.style.removeProperty('--visible-top');
  };
}
