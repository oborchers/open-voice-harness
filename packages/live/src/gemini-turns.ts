/** Input-turn bookkeeping for one Gemini session: which user input a model output answers. */
export class GeminiInputTurns {
  private turn = -1;
  private boundary = true;
  private atOutput: number | undefined;
  private seen = false;
  reset(): void {
    this.turn = -1;
    this.boundary = true;
    this.atOutput = undefined;
    this.seen = false;
  }
  /** Idle after model output closes the input, when no other boundary signal exists. */
  observeIdle(): void {
    if (this.seen) this.observeInput();
  }
  endModelOutput(): void {
    this.seen = false;
  }
  modelOutput(): void {
    if (this.seen) return;
    this.seen = true;
    this.atOutput = this.boundary ? this.turn + 1 : this.turn;
  }
  observeInput(): void {
    // Keep an input that already started during the model's output.
    if (this.atOutput === this.turn) this.boundary = true;
  }
  startBoundary(): void {
    this.boundary = true;
  }
  inputId(generation: number): string {
    if (this.boundary) this.turn++;
    this.boundary = false;
    return `gemini_${generation}_${this.turn}_in`;
  }
}
