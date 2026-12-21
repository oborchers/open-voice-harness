import type { Page } from 'playwright';

/** A real wheel or touch movement toward older messages, with the momentum of a fling. */
export async function scrollUp(
  page: Page,
  layout: { width: number; height: number; mobile: boolean },
  distance: number,
) {
  const x = Math.round(layout.width / 2);
  const y = Math.round(layout.height / 3);
  if (!layout.mobile) {
    await page.mouse.move(x, y);
    await page.mouse.wheel(0, -distance);
    return;
  }
  const client = await page.context().newCDPSession(page);
  await client.send('Input.synthesizeScrollGesture', {
    x,
    y,
    yDistance: distance,
    gestureSourceType: 'touch',
    speed: 2400,
  });
  await client.detach();
}
