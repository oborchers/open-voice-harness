/**
 * What OVH knows about the running call of a working folder: the part of the list that the user
 * chose, the versions that the model was given and those that a screen shows. It lasts one call.
 */
export interface DeskCallState {
  since: string | undefined;
  scope?: string | undefined;
  /** By decision ID: the version given to the model, and whether with all its content. */
  given: Map<string, { revision: number; whole: boolean }>;
  /** By decision ID: the version that is open on a visible page. */
  visible: Map<string, number>;
}

export class DeskCalls {
  private readonly folders = new Map<string, DeskCallState>();
  constructor(private readonly callSince: (folder: string) => string | undefined) {}
  /** A new or ended call starts afresh, except for what the screens show. */
  of(folder: string): DeskCallState {
    const since = this.callSince(folder);
    const known = this.folders.get(folder);
    if (known && known.since === since) return known;
    const next = { since, given: new Map(), visible: known?.visible ?? new Map() };
    this.folders.set(folder, next);
    return next;
  }
}
