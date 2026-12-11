/** Fixed windows count admitted and rejected writes after the browser boundary. */
export class SecretWriteLimit {
  private window = -1;
  private total = 0;
  private readonly peers = new Map<string, number>();
  constructor(private readonly now: () => number) {}
  allow(peer: string): boolean {
    const window = Math.floor(this.now() / 60000);
    if (window !== this.window) {
      this.window = window;
      this.total = 0;
      this.peers.clear();
    }
    this.total++;
    if (this.total > 20) return false;
    const count = (this.peers.get(peer) ?? 0) + 1;
    this.peers.set(peer, count);
    return count <= 5;
  }
}
