/** The quiet time after the model's last words before its hang-up takes effect. */
const quietMs = 1000;

/**
 * A hang-up the model asked for. The call ends once the model has the tool result and the device
 * played its last words, or at once when the browser or the provider connection is lost.
 */
export class PendingHangUp {
  private pending: { quietSince?: number; lost?: true } | undefined;
  constructor(private readonly now: () => number) {}
  get requested(): boolean {
    return this.pending !== undefined;
  }
  request(): void {
    this.pending ??= {};
  }
  /** The result of the tool call was handed to the provider. */
  delivered(): void {
    if (this.pending) this.pending.quietSince = this.now();
  }
  /** The device started or stopped playing, so the quiet time starts again. */
  sound(): void {
    if (this.pending?.quietSince !== undefined) this.pending.quietSince = this.now();
  }
  lost(): void {
    if (this.pending) this.pending.lost = true;
  }
  due({ connected, playing }: { connected: boolean; playing: boolean }): boolean {
    const pending = this.pending;
    if (!pending) return false;
    if (pending.lost || !connected) return true;
    if (pending.quietSince === undefined) return false;
    if (playing) pending.quietSince = this.now();
    return this.now() - pending.quietSince >= quietMs;
  }
  clear(): void {
    this.pending = undefined;
  }
}
