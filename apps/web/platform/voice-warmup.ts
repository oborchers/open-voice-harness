/** Let the page finish loading and paint before optional voice downloads compete for bandwidth. */
export function deferVoiceWarmup(warm: () => void, page: Document = document): () => void {
  const view = page.defaultView!;
  let done = false;
  let frame = 0;
  let idle: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clean = () => {
    page.removeEventListener('pointerover', intent);
    page.removeEventListener('focusin', intent);
    view.removeEventListener('load', loaded);
    view.cancelAnimationFrame(frame);
    if (idle !== undefined) view.cancelIdleCallback(idle);
    clearTimeout(timer);
  };
  const begin = () => {
    if (done) return;
    done = true;
    clean();
    warm();
  };
  const intent = (event: Event) => {
    const target = event.target;
    if (!(target instanceof view.Element)) return;
    const button = target.closest('button');
    if (
      button &&
      /call|(?:start|resume) conversation/i.test(
        button.getAttribute('aria-label') ?? button.textContent ?? '',
      )
    )
      begin();
  };
  const loaded = () => {
    frame = view.requestAnimationFrame(() => {
      frame = view.requestAnimationFrame(() => {
        // Keep a short head start for history and other critical application reads.
        timer = setTimeout(() => {
          if (view.requestIdleCallback) idle = view.requestIdleCallback(begin, { timeout: 2000 });
          else begin();
        }, 1000);
      });
    });
  };
  page.addEventListener('pointerover', intent);
  page.addEventListener('focusin', intent);
  if (page.readyState === 'complete') loaded();
  else view.addEventListener('load', loaded, { once: true });
  return () => {
    done = true;
    clean();
  };
}
