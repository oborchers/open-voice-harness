/** Keep browser codec parameters intact. RED needs Opus as its primary payload. */
export function preferRed(peer: RTCPeerConnection, codecs: RTCRtpCodec[]): void {
  if (!codecs.some((codec) => codec.mimeType.toLowerCase() === 'audio/red')) return;
  if (!codecs.some((codec) => codec.mimeType.toLowerCase() === 'audio/opus')) return;
  const rank = (codec: RTCRtpCodec) => {
    const mime = codec.mimeType.toLowerCase();
    return mime === 'audio/red' ? 0 : mime === 'audio/opus' ? 1 : 2;
  };
  const preferred = [...codecs].sort((a, b) => rank(a) - rank(b));
  for (const transceiver of peer.getTransceivers()) {
    if (transceiver.receiver.track.kind !== 'audio') continue;
    try {
      transceiver.setCodecPreferences?.(preferred);
    } catch {
      // A rejected preference list must not prevent the browser's default offer.
    }
  }
}
