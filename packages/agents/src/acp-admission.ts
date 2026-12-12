/** Runtime-wide FIFO among tasks whose agent profile has a free slot. */
export class AcpAdmission {
  private active = 0;
  private readonly counts = new Map<object | string, number>();
  private readonly waiting: {
    owner: object | string;
    limit: number;
    start: (release: () => void) => void;
    ready: () => boolean;
  }[] = [];
  constructor(private readonly limit = 4) {}
  enqueue(
    owner: object | string,
    limit: number,
    start: (release: () => void) => void,
    ready: () => boolean = () => true,
  ): () => void {
    const entry = { owner, limit, start, ready };
    this.waiting.push(entry);
    this.drain();
    return () => {
      const index = this.waiting.indexOf(entry);
      if (index >= 0) this.waiting.splice(index, 1);
    };
  }
  drain(): void {
    while (this.limit === 0 || this.active < this.limit) {
      const index = this.waiting.findIndex(
        (entry) =>
          entry.ready() && (entry.limit === 0 || (this.counts.get(entry.owner) ?? 0) < entry.limit),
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
        const remaining = this.counts.get(entry.owner)! - 1;
        if (remaining > 0) this.counts.set(entry.owner, remaining);
        else this.counts.delete(entry.owner);
        this.drain();
      });
    }
  }
}
