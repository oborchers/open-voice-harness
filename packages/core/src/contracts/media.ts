/** An audio or video file, which the web app plays. OVH never reads what it holds. */
export function playableMedia(mediaType: string): boolean {
  return /^(audio|video)\//.test(mediaType);
}
