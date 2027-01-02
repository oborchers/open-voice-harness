/** An audio or video file, which the web app plays. OVH never reads what it holds. */
export function playableMedia(mediaType: string): boolean {
  return /^(audio|video)\//.test(mediaType);
}

const mediaTypeForm = /^[\w!#$&^.+-]+\/[\w!#$&^.+-]+$/;

/** A `type/subtype` without parameters. Only such a value goes into a response header. */
export function wellFormedMediaType(value: string): boolean {
  return mediaTypeForm.test(value);
}

/** Every file, unless the profile names the accepted types. */
export function allowsMediaType(
  { mediaTypes }: { mediaTypes?: readonly string[] },
  mediaType: string,
): boolean {
  return mediaTypes ? mediaTypes.includes(mediaType) : wellFormedMediaType(mediaType);
}

const inlineImages = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

/** An image that every browser shows. Any other one, HEIC for example, is a plain file. */
export function attachmentKind(mediaType: string): 'image' | 'file' {
  return inlineImages.includes(mediaType) ? 'image' : 'file';
}

/** A file whose content reaches a text model as quoted text. */
export function textMediaType(mediaType: string): boolean {
  return mediaType.startsWith('text/') || mediaType === 'application/json';
}
