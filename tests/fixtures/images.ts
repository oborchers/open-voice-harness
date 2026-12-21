/** A real 1x1 PNG. */
export const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
export const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64');
export const html = Buffer.from('<!doctype html><script></script>').toString('base64');

/** A PNG signature followed by filler, for tests of size limits. */
export function paddedPng(bytes: number): string {
  const data = Buffer.alloc(bytes, 1);
  Buffer.from(png, 'base64').copy(data);
  return data.toString('base64');
}
