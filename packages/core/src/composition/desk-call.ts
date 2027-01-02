/**
 * What OVH knows about the running call of a working folder: the part of the list that the user
 * chose, the versions that were shown and given to the model and those open on a visible page. It lasts one call.
 */
/** What the model was given and the user could see of a decision when it was shown. */
export interface Shown {
  revision: number;
  fingerprint: string | undefined;
  onScreen: boolean;
}

interface Visible {
  revision: number;
  fingerprint: string | undefined;
  at: number;
}

export interface DeskCallState {
  since: string | undefined;
  scope?: string | undefined;
  /** By decision ID: what the call showed and gave to the model in full. */
  given: Map<string, Shown>;
  /** By number: the decision that was last shown under it. */
  numbers: Map<string, string>;
  /** By decision ID: the version that is open on a visible page, and when that was last said. */
  visible: Map<string, Visible>;
}

export class DeskCalls {
  private readonly folders = new Map<string, DeskCallState>();
  constructor(private readonly callSince: (folder: string) => string | undefined) {}
  /** A new or ended call starts afresh, except for what the screens show. */
  of(folder: string): DeskCallState {
    const since = this.callSince(folder);
    const known = this.folders.get(folder);
    if (known && known.since === since) return known;
    const visible = known?.visible ?? new Map<string, Visible>();
    const next = { since, given: new Map(), numbers: new Map(), visible };
    this.folders.set(folder, next);
    return next;
  }
}
