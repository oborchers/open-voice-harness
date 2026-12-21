import type { Page } from 'playwright';

/**
 * A real wheel or finger movement toward older messages. A distance longer than the screen starts
 * within one screen of the top and runs past it, as a fling does. The finger is moved by touch
 * events, because a synthesized scroll gesture sends none on Linux.
 */
export async function scrollUp(
  page: Page,
  layout: { width: number; height: number; mobile: boolean },
  distance: number,
) {
  await page.locator('.fade-top').evaluate(async (element, distance) => {
    if (distance <= element.clientHeight) return;
    element.scrollTop = element.clientHeight / 2;
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  }, distance);
  const x = Math.round(layout.width / 2);
  const y = Math.round(layout.height / 4);
  if (!layout.mobile) {
    await page.mouse.move(x, y);
    await page.mouse.wheel(0, -distance);
    return;
  }
  const client = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', at?: number) =>
    client.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: at === undefined ? [] : [{ x, y: at }],
    });
  const travel = Math.min(distance, Math.round(layout.height / 2));
  await touch('touchStart', y);
  for (let moved = 40; moved < travel; moved += 40) await touch('touchMove', y + moved);
  await touch('touchMove', y + travel);
  await touch('touchEnd');
  await client.detach();
}
