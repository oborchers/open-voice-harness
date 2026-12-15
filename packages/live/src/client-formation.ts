/** Transcript timing is evidence, never a provider guarantee of completion. */
export interface ClientFragment {
  role: 'user' | 'assistant';
  text: string;
  start: number;
  end: number;
  received: number;
  typed?: true;
}
export interface ClientOrder {
  anchor: number;
  text: string;
  confirmed?: boolean;
}
const affirmative =
  /^(?:ja(?:[,! ]+(?:mach|bitte|mach das))?|yes(?:[,! ]+(?:please|do it))?|okay|ok)[.!\s]*$/i;
const deferred =
  /(?:nach meiner bestätigung|nach bestätigung|wenn ich (?:ja sage|bestätige)|after (?:my )?confirmation|when i confirm)/i;
const unfinished = /(?:\b(?:nicht|not)\b(?![\s\S]*\b(?:sondern|but)\b)|[,;:]\s*$)/i;

export class ClientFormation {
  readonly fragments: ClientFragment[] = [];
  private readonly reserved = new Set<number>();
  private readonly clarificationBoundaries = new Map<number, number>();
  private pending: ClientOrder | undefined;
  private pendingExpiresAt = 0;
  revision = 0;
  constructor(private readonly confirmationTimeoutMs = 0) {}
  add(fragment: ClientFragment): void {
    this.fragments.push(fragment);
    if (fragment.role === 'user') this.revision++;
  }
  reserve(order: ClientOrder, clarifiedThrough?: number): void {
    this.reserved.add(order.anchor);
    if (clarifiedThrough !== undefined)
      this.clarificationBoundaries.set(order.anchor, clarifiedThrough);
    if (this.pending?.anchor === order.anchor) this.pending = undefined;
  }
  inspect(
    offset: number,
    now: number,
  ): {
    kind: 'wait' | 'clarify' | 'order' | 'duplicate';
    order?: ClientOrder;
  } {
    if (this.confirmationTimeoutMs > 0 && now >= this.pendingExpiresAt) this.pending = undefined;
    const fragments = this.fragments.filter((f) => f.role === 'user' && f.start <= offset);
    if (!fragments.length || fragments.some((f) => !f.typed && now - f.received < 600))
      return { kind: 'wait' };
    const orders = this.orders(fragments);
    const next = orders.find((order) => !this.reserved.has(order.anchor));
    if (!next) return { kind: 'duplicate' };
    if (!next.text.trim()) return { kind: 'wait' };
    if (affirmative.test(next.text.trim())) {
      if (!this.pending) return { kind: 'clarify' };
      this.reserved.add(next.anchor);
      return { kind: 'order', order: { ...this.pending, confirmed: true } };
    }
    this.pending = undefined;
    if (
      !fragments.some((fragment) => fragment.typed && fragment.start === next.anchor) &&
      unfinished.test(next.text)
    )
      return { kind: 'wait' };
    if (deferred.test(next.text)) {
      this.pending = next;
      this.pendingExpiresAt = now + this.confirmationTimeoutMs;
      this.reserved.add(next.anchor);
      const confirmation = orders.find((order) => order.anchor > next.anchor);
      if (!confirmation) return { kind: 'clarify' };
      if (!affirmative.test(confirmation.text.trim())) {
        this.pending = undefined;
        return { kind: 'clarify' };
      }
      this.reserved.add(confirmation.anchor);
      return { kind: 'order', order: { ...next, confirmed: true } };
    }
    return { kind: 'order', order: next };
  }
  private orders(fragments: ClientFragment[]): ClientOrder[] {
    const orders: ClientOrder[] = [];
    let current: ClientOrder | undefined;
    let previousTyped = false;
    for (const fragment of fragments) {
      // A new fragment after sentence punctuation starts a separate explicit request.
      // Corrections remain attached to the preceding request.
      const boundary = current && this.clarificationBoundaries.get(current.anchor);
      if (
        !current ||
        fragment.typed ||
        previousTyped ||
        (boundary !== undefined && fragment.start > boundary) ||
        (/[.!?]\s*$/.test(current.text) &&
          !/^\s*(?:[,;]|sondern\b|but\b|nein\b|no\b)/i.test(fragment.text))
      ) {
        current = { anchor: fragment.start, text: fragment.text };
        orders.push(current);
      } else current.text += fragment.text;
      previousTyped = !!fragment.typed;
    }
    return orders;
  }
}
