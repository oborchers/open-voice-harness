/** What a reload needs to bring unsent text back. The tab's session storage survives a reload and
 * dies with the tab, so a draft never reaches another tab or device. Files are never stored,
 * only their names, so the person can choose them again. */
const prefix = 'ovh.draft.';

export interface SavedDraft {
  text: string;
  /** Names of the attachments the draft had. */
  files: string[];
  /** The message was on its way when the page went away, so the server may hold it. */
  sending: boolean;
}

export const draftStore = {
  /** A draft without text and files is removed. */
  write(name: string, draft: SavedDraft): void {
    try {
      if (!draft.text && !draft.files.length) sessionStorage.removeItem(prefix + name);
      else sessionStorage.setItem(prefix + name, JSON.stringify(draft));
    } catch {
      // Storage can be unavailable or full. The draft then lasts for this page only.
    }
  },
  /** The conversation is gone, so is its draft. */
  clear(name: string): void {
    try {
      sessionStorage.removeItem(prefix + name);
    } catch {
      // See write.
    }
  },
  read(name: string): SavedDraft | undefined {
    try {
      const raw = sessionStorage.getItem(prefix + name);
      if (raw === null) return undefined;
      const value = JSON.parse(raw) as Partial<SavedDraft>;
      if (typeof value.text !== 'string' || !Array.isArray(value.files)) {
        draftStore.clear(name);
        return undefined;
      }
      return {
        text: value.text,
        files: value.files.filter((file): file is string => typeof file === 'string'),
        sending: value.sending === true,
      };
    } catch {
      draftStore.clear(name);
      return undefined;
    }
  },
};
