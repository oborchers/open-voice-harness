/** An opt-in test log. It lives in this page's memory and has no network sink. */
export class CallDiagnostics {
  private recording = false;
  private lines: string[] = [];
  private readonly listeners = new Set<() => void>();

  constructor(private readonly browser: () => string) {}

  subscribe = (changed: () => void): (() => void) => {
    this.listeners.add(changed);
    return () => this.listeners.delete(changed);
  };

  snapshot = (): string => this.lines.join('\n');

  enabled(): boolean {
    return this.recording;
  }

  start(): void {
    this.lines = [];
    this.recording = true;
    this.record('browser', this.browser());
  }

  stop(): void {
    this.recording = false;
    this.publish();
  }

  clear(): void {
    this.recording = false;
    this.lines = [];
    this.publish();
  }

  record = (event: string, detail: string): void => {
    if (!this.recording) return;
    const line = detail.replace(/\r\n?|\n/g, ' ');
    this.lines.push(`${new Date().toISOString()} ${event}: ${line}`);
    if (this.lines.length > 500) this.lines.shift();
    this.publish();
  };

  private publish(): void {
    for (const changed of this.listeners) changed();
  }
}
