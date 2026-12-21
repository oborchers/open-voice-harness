/** The image formats shown inline. The bytes decide, never the sender's label. */
export function imageType(bytes: Buffer): string | undefined {
  const starts = (hex: string) => bytes.subarray(0, hex.length / 2).toString('hex') === hex;
  if (starts('89504e470d0a1a0a')) return 'image/png';
  if (starts('ffd8ff')) return 'image/jpeg';
  if (starts('474946383761') || starts('474946383961')) return 'image/gif';
  if (starts('52494646') && bytes.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
}

export const invalidImage = 'Image not shown: the data is not a PNG, JPEG, GIF or WebP image.';

export function oversizedImage(maxBytes: number): string {
  const limit = maxBytes >= 1048576 ? `${Math.floor(maxBytes / 1048576)} MB` : `${maxBytes} byte`;
  return `Image not shown: it is larger than the ${limit} upload limit.`;
}

/** Decodes base64 image data. Line breaks and omitted padding are accepted. */
export function decodeImage(data: string): Buffer | undefined {
  const compact = data.replace(/\s/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) return;
  return Buffer.from(compact, 'base64');
}
