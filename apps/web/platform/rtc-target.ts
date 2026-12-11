/** This is a target, never a ceiling on the browser's adaptive network minimum. */
export function requestJitterTarget(
  receiver: RTCRtpReceiver | undefined,
  target: number | null = 100,
): number | undefined {
  if (!receiver || target === null || !('jitterBufferTarget' in receiver)) return;
  try {
    receiver.jitterBufferTarget = target;
    return receiver.jitterBufferTarget ?? undefined;
  } catch {
    // Unsupported implementations keep their own buffering and omit the requested metric.
    return;
  }
}
