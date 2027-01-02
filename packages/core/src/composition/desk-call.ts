/**
 * What OVH knows about the running call of a working folder: the part of the list that the user
 * chose, the versions that were shown and given to the model and those open on a visible page. It lasts one call.
 */
export interface DeskCallState {
  since: string | undefined;
  scope?: string | undefined;
  /** By decision ID: the version that the call showed and gave to the model in full. */
  given: Map<string, number>;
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
