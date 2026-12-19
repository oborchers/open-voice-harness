import type { Page } from 'playwright';

/**
 * Drags one finger by single confirmed touch events. Input.synthesizeScrollGesture moves nothing on
 * the Linux runner, but real touch events reach the page like a finger does.
 * A positive distance moves the finger down, so the content scrolls up.
 */
export async function touchDrag(page: Page, x: number, y: number, distance: number) {
  const session = await page.context().newCDPSession(page);
  await page.evaluate(() => {
    const seen = window as Window & { touchMoves?: number };
    if (seen.touchMoves === undefined)
      document.addEventListener('touchmove', () => (seen.touchMoves = (seen.touchMoves ?? 0) + 1), {
        capture: true,
        passive: true,
      });
    seen.touchMoves = 0;
  });
  const steps = 12;
  try {
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x, y, id: 1 }],
    });
    for (let index = 1; index <= steps; index++)
      await session.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x, y: y + (distance * index) / steps, id: 1 }],
      });
  } finally {
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await session.detach();
  }
  const moves = await page.evaluate(() => (window as Window & { touchMoves?: number }).touchMoves);
  if (!moves) throw new Error('Touch input failure: the page received no touchmove.');
  await page.waitForTimeout(300);
}
