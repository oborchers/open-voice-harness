import type { ModelConfig } from '@ovh/core/contracts';

// The file types each text endpoint receives as they are. The sources stand in the matrix,
// docs/live-capabilities.md. Every other file reaches the model as quoted text or by name.
const images = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const pictures = [...images, 'application/pdf'];
const speech = ['audio/wav', 'audio/mp3', 'audio/mpeg'];
/** QuickTime goes out as video/mov, the name that Google and OpenRouter list. */
const routedVideo = ['video/mp4', 'video/mpeg', 'video/mov', 'video/quicktime', 'video/webm'];
const office = [
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.oasis.opendocument.text',
  'application/rtf',
  'application/vnd.apple.pages',
  'application/vnd.apple.keynote',
];
const google = [
  ...pictures,
  'image/heic',
  'image/heif',
  ...speech,
  'audio/aiff',
  'audio/aac',
  'audio/ogg',
  'audio/flac',
  ...routedVideo,
  'video/avi',
  'video/x-flv',
  'video/mpg',
  'video/wmv',
  'video/3gpp',
];

export function nativeMediaTypes(
  adapter: ModelConfig['adapter'],
  responses: boolean,
): readonly string[] {
  if (adapter === 'google') return google;
  if (adapter === 'anthropic') return pictures;
  // Only OpenAI documents office files. A compatible Responses server does not.
  if (responses) return adapter === 'openai' ? [...pictures, ...office] : pictures;
  if (adapter === 'openai') return [...pictures, ...speech];
  return [...pictures, ...speech, ...routedVideo];
}

/** The MIME type as the provider names it. */
export function providerMediaType(mediaType: string): string {
  return mediaType === 'video/quicktime' ? 'video/mov' : mediaType;
}
