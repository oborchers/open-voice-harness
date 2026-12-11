/** Runtime-wide FIFO among tasks whose agent profile has a free slot. */
export class AcpAdmission {
  private active = 0;
  private readonly counts = new Map<object, number>();
  private readonly waiting: {
    owner: object;
    limit: number;
    start: (release: () => void) => void;
  }[] = [];
  constructor(private readonly limit = 4) {}
  enqueue(owner: object, limit: number, start: (release: () => void) => void): () => void {
    const entry = { owner, limit, start };
    this.waiting.push(entry);
    this.drain();
    return () => {
      const index = this.waiting.indexOf(entry);
      if (index >= 0) this.waiting.splice(index, 1);
    };
  }
  private drain(): void {
    while (this.active < this.limit) {
      const index = this.waiting.findIndex(
        (entry) => (this.counts.get(entry.owner) ?? 0) < entry.limit,
      );
      if (index < 0) return;
      const entry = this.waiting.splice(index, 1)[0]!;
      this.active++;
      this.counts.set(entry.owner, (this.counts.get(entry.owner) ?? 0) + 1);
      let released = false;
      entry.start(() => {
        if (released) return;
        released = true;
        this.active--;
        this.counts.set(entry.owner, this.counts.get(entry.owner)! - 1);
        this.drain();
      });
    }
  }
}
