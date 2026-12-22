import { declaredToolBytes, declaredTools } from './context-limits';

/** Declarations reach the model with every request. Only the last named tools keep one. */
export class McpDeclarations {
  private readonly sizes = new Map<string, number>();
  private total = 0;

  has(name: string): boolean {
    return this.sizes.has(name);
  }

  /** Larger declarations are never declared and stay reachable through mcp_call. */
  tooLarge(size: number): boolean {
    return size > declaredToolBytes;
  }

  free(size: number): boolean {
    return this.sizes.size < declaredTools && this.total + size <= declaredToolBytes;
  }

  names(): string[] {
    return [...this.sizes.keys()];
  }

  delete(name: string): void {
    this.total -= this.sizes.get(name) ?? 0;
    this.sizes.delete(name);
  }

  /** A named tool counts as newest. Returns the names that no longer fit. */
  add(name: string, size: number, named: boolean): string[] {
    this.total += size - (this.sizes.get(name) ?? 0);
    if (named) this.sizes.delete(name);
    this.sizes.set(name, size);
    const evicted: string[] = [];
    for (const [oldest, oldSize] of this.sizes) {
      if (this.sizes.size <= declaredTools && this.total <= declaredToolBytes) break;
      this.sizes.delete(oldest);
      this.total -= oldSize;
      evicted.push(oldest);
    }
    return evicted;
  }
}
