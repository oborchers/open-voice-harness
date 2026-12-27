/** Enough words to find the sentence, few enough that a quote stays a place and no message. */
const markerWords = 8;
/** An answer longer than this keeps its end, where a loss can cut it off. */
const keptChars = 4000;
/**
 * How far the text runs ahead of the sound. With GPT-Live 1.2 it was at least 0.7 to 1.8 s. The
 * cut is put back by this much, because a repeated sentence does no harm and a skipped one does.
 */
const textLeadMs = 2000;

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
  private length = 0;
  /** How much of the text had arrived when the sound ended. */
  private arrived: number | undefined;

  reported(at: number): void {
    this.reportedAt = at;
  }
  spoke(at: number, text: string): void {
    this.said.push({ at, text });
    this.length += text.length;
    // After a loss the place in the text must not move.
    while (this.arrived === undefined && this.length > keptChars && this.said.length > 1)
      this.length -= this.said.shift()!.text.length;
  }
  clear(): void {
    this.said = [];
    this.length = 0;
    this.arrived = undefined;
  }
  /** The sound was cut off at this time at the latest. */
  cut(at: number): void {
    const end = Math.min(at, this.reportedAt ?? at) - textLeadMs;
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
    // Zero means that the loss came before any of the text was heard.
    if (this.arrived === undefined) return;
    const text = this.said.map((piece) => piece.text).join('');
    const before = text.slice(0, this.arrived).trimEnd();
    // A period after a digit can be a date, as in "3. Januar". Then it starts a sentence earlier.
    // GPT-Live can join two sentences without a space.
    const ends = [...before.slice(0, -1).matchAll(/(?<!\d)[.!?](?=\s|\p{Lu}\p{Ll})|[。！？]/gu)];
    const from = ends.length ? ends.at(-1)!.index + 1 : 0;
    const words = text.slice(from).match(/[\p{L}\p{M}\p{N}'’-]+/gu);
    return words?.slice(0, markerWords).join(' ');
  }
}
