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

const omitted = /^(script|style|template|noscript|iframe|object)$/;
const block =
  /^(address|article|aside|blockquote|br|caption|dd|details|div|dl|dt|figcaption|figure|footer|h[1-6]|header|hr|main|nav|ol|p|pre|section|summary|svg|table|text|ul)$/;

function nodeText(node: Node, verbatim: boolean): string {
  const tag = node.nodeName.toLowerCase();
  if (tag === '#text') {
    const value = node.textContent ?? '';
    return verbatim ? value : value.replace(/\s+/g, ' ');
  }
  if (tag === '#comment' || omitted.test(tag)) return '';
  const inner = Array.from(node.childNodes, (child) =>
    nodeText(child, verbatim || tag === 'pre'),
  ).join('');
  if (tag === 'li') return `\n• ${inner.trim()}`;
  if (tag === 'tr') return `\n${inner.trim()}`;
  if (tag === 'td' || tag === 'th') return `${inner.trim()}   `;
  if (tag === 'button') return `${inner} `;
  return block.test(tag) ? `\n${inner}\n` : inner;
}

/** The words of a file without running or loading anything of it. */
export function readableText(html: string): string {
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  return nodeText(body, false)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n (?! )/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
