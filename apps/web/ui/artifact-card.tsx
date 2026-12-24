import { FileText, Trash2 } from 'lucide-react';
import { createContext, useContext } from 'react';

/** Opens an artifact again from its place in the transcript. */
export const ArtifactOpener = createContext<((id: string) => void) | undefined>(undefined);

/** What stays in the transcript of a deleted text. It opens nothing. */
export function DeletedText({ anchor, time }: { anchor: string; time: string }) {
  return (
    <p
      id={`tool-${anchor}`}
      tabIndex={-1}
      className="flex items-center gap-2 px-3 text-sm text-muted"
    >
      <Trash2 className="size-4 shrink-0" aria-hidden="true" />
      Text deleted · {time}
    </p>
  );
}

export function ArtifactCard({
  anchor,
  artifact,
  title,
  sender,
  time,
}: {
  /** The transcript row, so a search result can focus it. */
  anchor: string;
  artifact: string;
  title: string | undefined;
  /** Who put it here, when that was not the model. */
  sender: string | undefined;
  time: string;
}) {
  const open = useContext(ArtifactOpener);
  return (
    <button
      type="button"
      id={`tool-${anchor}`}
      className="flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-xl border border-line px-3 py-2 text-left hover:bg-soft"
      onClick={() => open!(artifact)}
    >
      <FileText className="size-5 shrink-0 text-accent" aria-hidden="true" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-base">{title || 'Text'}</span>
        <span className="block truncate text-xs text-muted">
          {[sender, time, 'Open text'].filter(Boolean).join(' · ')}
        </span>
      </span>
    </button>
  );
}
