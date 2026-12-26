/** Enough words to find the sentence, few enough that a quote stays a place and no message. */
const markerWords = 8;

/**
 * Where the sound of an answer ended when the connection was lost. The transcript runs ahead of the
 * sound, and the voice can go on for a while when nobody hears it, so the restored history shows
 * sentences as said that never reached the caller.
 */
export class UnheardAnswer {
  /** What the voice said since the caller's last words, with the time each piece arrived. */
  private said: { at: number; text: string }[] = [];
  /** The page last reported anything at this time, so it can have played audio until then. */
  private reportedAt: number | undefined;
  /** How much of the text had arrived when the sound ended. */
  private arrived: number | undefined;

  reported(at: number): void {
    this.reportedAt = at;
  }
  spoke(at: number, text: string): void {
    this.said.push({ at, text });
  }
  clear(): void {
    this.said = [];
    this.arrived = undefined;
  }
  /** The sound was cut off at this time at the latest. */
  cut(at: number): void {
    const end = Math.min(at, this.reportedAt ?? at);
    this.arrived = this.said
      .filter((piece) => piece.at <= end)
      .reduce((sum, { text }) => sum + text.length, 0);
  }
  /** Nothing that the voice said is missing. */
  complete(): void {
    this.arrived = undefined;
  }
  /** The first words of the first sentence that the caller did not hear to its end. */
  get start(): string | undefined {
    if (!this.arrived) return;
    const text = this.said.map((piece) => piece.text).join('');
    const before = text.slice(0, this.arrived).trimEnd();
    const ends = [...before.slice(0, -1).matchAll(/[.!?](?=\s)|[。！？]/g)];
    const from = ends.length ? ends.at(-1)!.index + 1 : 0;
    const words = text.slice(from).match(/[\p{L}\p{M}\p{N}'’-]+/gu);
    return words?.slice(0, markerWords).join(' ');
  }
}
