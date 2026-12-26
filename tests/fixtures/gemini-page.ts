/**
 * Connects a scripted provider to the scripted voice client that plays the browser page. The fake
 * SDP answer names the provider, and the client then carries its data channel.
 */
export interface Page {
  /** A message of the provider, forwarded like the page forwards it. */
  emit(event: object): void;
  /** Sound of the provider beside its messages, at this pitch, on a peer that speaks. */
  tone?(hz: number, ms: number): void;
  /** Ends every sound that still runs. */
  hush?(): void;
}
export interface DataPeer {
  attach(page: Page): void;
  /** A message the page sends to the provider, unchanged. */
  command(data: string): void;
  /** The page closed the peer of this session. */
  dropped?(): void;
}

const peers = new Map<string, DataPeer>();
let count = 0;

export function registerPeer(peer: DataPeer): string {
  const name = `data-peer-${++count}`;
  peers.set(name, peer);
  return `v=0\r\ns=${name}\r\n`;
}

export function answeringPeer(sdp: string): DataPeer | undefined {
  return peers.get(/s=(data-peer-\d+)/.exec(sdp)?.[1] ?? '');
}
