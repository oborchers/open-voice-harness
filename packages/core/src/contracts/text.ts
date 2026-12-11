/** UTF-16 offsets remain compatible with String.length without splitting a code point. */
export function textPage(value: string, offset: number, length: number) {
  let start = Math.min(offset, value.length);
  if (low(value.charCodeAt(start)) && start > 0) start--;
  let end = Math.min(start + length, value.length);
  if (low(value.charCodeAt(end))) end--;
  // A one-unit page must still make progress over a surrogate pair.
  if (end === start && end < value.length) end += 2;
  return { text: value.slice(start, end), start, end };
}
function low(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}
