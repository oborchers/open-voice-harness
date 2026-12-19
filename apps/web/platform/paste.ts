/** Safari and iOS browser shells use WebKit. Desktop Chromium also says AppleWebKit in its UA. */
export function webKitClipboard(
  navigator: Pick<Navigator, 'userAgent' | 'vendor' | 'maxTouchPoints'>,
) {
  const { userAgent, vendor, maxTouchPoints } = navigator;
  const ios =
    /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1);
  return (
    /AppleWebKit\//.test(userAgent) &&
    (ios || vendor === 'Apple Computer, Inc.') &&
    !/(?:Chrome|Chromium|Edg|OPR|Firefox)\//.test(userAgent)
  );
}

const lineEnds = (text: string) => text.replace(/\r\n?/g, '\n');
const withoutEnd = (text: string) => lineEnds(text).replace(/\n+$/, '');

async function textItems(items: ClipboardItem[]): Promise<string[]> {
  if (!items[0]?.types.includes('text/plain')) return [];
  const plain = items.filter((item) => item.types.includes('text/plain'));
  if (plain.length < 2) return [];
  return Promise.all(plain.map(async (item) => (await item.getType('text/plain')).text()));
}

/** Preserve each item, with one newline at each boundary, including the last item's final newline. */
function joined(items: string[]): string {
  return items
    .map((text, index) => {
      let normalized = lineEnds(text);
      if (index) normalized = normalized.replace(/^\n+/, '');
      if (index < items.length - 1) normalized = normalized.replace(/\n+$/, '');
      return normalized;
    })
    .join('\n');
}

/**
 * Begin synchronously inside a real paste event, where WebKit allows DOM paste access.
 * Native paste stays immediate. The returned callback runs after its input updates the draft.
 */
export function recoverWebKitPaste(
  field: HTMLTextAreaElement,
): ((replace: (text: string) => boolean) => void) | undefined {
  const navigator = field.ownerDocument.defaultView?.navigator;
  if (!navigator || !webKitClipboard(navigator) || !navigator.clipboard?.read) return;
  let reading: Promise<string[]>;
  try {
    reading = navigator.clipboard
      .read()
      .then(textItems)
      .catch(() => []);
  } catch {
    return;
  }
  const prefix = field.value.slice(0, field.selectionStart);
  const suffix = field.value.slice(field.selectionEnd);
  return (replace) => {
    const native = field.value;
    if (!native.startsWith(prefix) || !native.endsWith(suffix)) return;
    const inserted = native.slice(prefix.length, native.length - suffix.length);
    void reading.then((items) => {
      if (
        items.length < 2 ||
        withoutEnd(items[0]!) !== withoutEnd(inserted) ||
        !field.isConnected ||
        field.value !== native
      )
        return;
      const complete = joined(items);
      const value = prefix + complete + suffix;
      if (!replace(value)) return;
      field.value = value;
      field.setSelectionRange(prefix.length + complete.length, prefix.length + complete.length);
    });
  };
}
