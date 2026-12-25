/**
 * What a hostile HTML file of another sender may do is bounded here and by `frame-src 'none'`
 * on the app page, which the frame inherits and which stops it from navigating anywhere.
 */
const policy = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  "connect-src 'none'",
  "media-src 'none'",
  "frame-src 'none'",
  "worker-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "webrtc 'block'",
].join('; ');

/**
 * Runs before the file. It only raises the bar, because a frame inside the file starts fresh:
 * it takes away peer connections and the history of the app, keeps a link from replacing the
 * page and lets a link to a place inside the file work, which a frame of this kind cannot.
 */
const guard = `delete window.RTCPeerConnection;delete window.webkitRTCPeerConnection;
for (const key of ['back', 'forward', 'go']) History.prototype[key] = () => {};
addEventListener('click', (event) => {
  const link = event.target.closest?.('a[href], area[href]');
  const href = link?.getAttribute('href').trim();
  if (event.defaultPrevented || href === undefined || /^javascript:/i.test(href)) return;
  event.preventDefault();
  if (href.startsWith('#')) location.replace('about:srcdoc' + href);
});`;

/** Features the frame is refused by name, beside what its sandbox refuses anyway. */
export const frameAllow = [
  'accelerometer',
  'autoplay',
  'camera',
  'clipboard-read',
  'clipboard-write',
  'display-capture',
  'fullscreen',
  'geolocation',
  'gyroscope',
  'magnetometer',
  'microphone',
  'midi',
  'payment',
  'screen-wake-lock',
  'usb',
]
  .map((feature) => `${feature} 'none'`)
  .join('; ');

/** The page of a file, with the policy as its first element. */
export function frameDocument(html: string): string {
  return `<meta http-equiv="Content-Security-Policy" content="${policy}"><meta charset="utf-8"><script>${guard}</script>${html}`;
}
