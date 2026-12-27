import { FileText, Trash2 } from 'lucide-react';
import { createContext, useContext } from 'react';
import { Topic } from './topic';

export interface Sheets {
  open: (id: string) => void;
  /** The artifact of each PDF or HTML file of the conversation, by file ID. */
  files: ReadonlyMap<string, string>;
  /** The topic of each artifact that has one. */
  topics: ReadonlyMap<string, string>;
}

/** Opens an artifact again from its place in the transcript. */
export const ArtifactOpener = createContext<Sheets | undefined>(undefined);

/** What stays in the transcript of a deleted text or file. It opens nothing. */
export function Deleted({ anchor, time, file }: { anchor: string; time: string; file: boolean }) {
  return (
    <p
      id={`tool-${anchor}`}
      tabIndex={-1}
      className="flex items-center gap-2 px-3 text-sm text-muted"
    >
      <Trash2 className="size-4 shrink-0" aria-hidden="true" />
      {file ? 'File' : 'Text'} deleted · {time}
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
  const sheets = useContext(ArtifactOpener);
  const file = [...(sheets?.files.values() ?? [])].includes(artifact);
  const topic = sheets?.topics.get(artifact);
  return (
    <button
      type="button"
      id={`tool-${anchor}`}
      className="flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-xl border border-line px-3 py-2 text-left hover:bg-soft"
      onClick={() => sheets!.open(artifact)}
    >
      <FileText className="size-5 shrink-0 text-accent" aria-hidden="true" />
      <span className="min-w-0 flex-1">
        {topic && <Topic topic={topic} />}
        <span className="block truncate text-base">{title || (file ? 'File' : 'Text')}</span>
        <span className="block truncate text-xs text-muted">
          {[sender, time, file ? 'Open file' : 'Open text'].filter(Boolean).join(' · ')}
        </span>
      </span>
    </button>
  );
}
